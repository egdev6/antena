// #173: the instance-identity repair lock is a hard-linked file or a directory. Another process
// removing it makes Windows report EPERM/EACCES/EBUSY instead of ENOENT. Inspecting the lock must
// tolerate that (no abort, no stealing), while deletion errors and everything else keep surfacing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { instanceId } = await import(new URL('../src/instance-id.mjs', import.meta.url).href);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t, shape = 'file') {
  // instanceId() canonicalises the directory; Windows short paths (RUNNER~1) would not match.
  const dir = fs.realpathSync.native(await mkdtemp(path.join(tmpdir(), 'lock-independent-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'instance.json'), lock = file + '.repair.lock';
  const corrupt = Buffer.from('{broken');
  fs.writeFileSync(file, corrupt);
  if (shape === 'directory') fs.mkdirSync(lock);
  const owner = shape === 'directory' ? path.join(lock, 'owner.json') : lock;
  const lockBytes = Buffer.from(JSON.stringify({ pid: process.pid, createdAt: 0, token: 'stale' }));
  fs.writeFileSync(owner, lockBytes);
  return { dir, file, lock, owner, corrupt, lockBytes };
}

for (const code of ['EPERM', 'EACCES', 'EBUSY']) for (const shape of ['file', 'directory']) {
  test(`stale ${shape} deletion ${code} surfaces unchanged`, async t => {
    const f = await fixture(t, shape), original = fs.unlinkSync;
    const error = Object.assign(new Error(`synthetic ${code} unlink`), { code });
    let calls = 0;
    fs.unlinkSync = function (target, ...args) {
      if (String(target) === f.owner && calls++ === 0) throw error;
      return original.call(this, target, ...args);
    };
    try {
      await assert.rejects(instanceId(f.dir), err => err === error);
      assert.deepEqual(fs.readFileSync(f.file), f.corrupt);
      assert.deepEqual(fs.readFileSync(f.owner), f.lockBytes);
    } finally { fs.unlinkSync = original; }
  });
}

for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
  test(`old empty directory removal ${code} surfaces unchanged`, async t => {
    const f = await fixture(t, 'directory'), unlink = fs.unlinkSync;
    unlink(f.owner);
    fs.utimesSync(f.lock, new Date(0), new Date(0));
    const original = fs.rmdirSync;
    const error = Object.assign(new Error(`synthetic ${code} rmdir`), { code });
    let calls = 0;
    fs.rmdirSync = function (target, ...args) {
      if (String(target) === f.lock && calls++ === 0) throw error;
      return original.call(this, target, ...args);
    };
    try {
      await assert.rejects(instanceId(f.dir), err => err === error);
      assert.deepEqual(fs.readFileSync(f.file), f.corrupt);
      assert.deepEqual(fs.readdirSync(f.lock), []);
    } finally { fs.rmdirSync = original; }
  });
}

test('a one-time EPERM during the final ownership check releases our lock', async t => {
  const f = await fixture(t), read = fs.readFileSync;
  fs.unlinkSync(f.lock);
  let reads = 0, injected = false;
  fs.readFileSync = function (target, ...args) {
    if (String(target) === f.lock && ++reads === 3) {
      injected = true;
      throw Object.assign(new Error('synthetic EPERM final read'), { code: 'EPERM' });
    }
    return read.call(this, target, ...args);
  };
  try {
    const id = await instanceId(f.dir);
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.equal(injected, true);
    await pause(150);
    assert.equal(fs.existsSync(f.lock), false, 'our uncontended lock must not be abandoned');
  } finally { fs.readFileSync = read; }
});

test('a stale lock pending deletion is reclaimed instead of aborting startup', async t => {
  for (const shape of ['file', 'directory']) {
    const f = await fixture(t, shape), read = fs.readFileSync;
    let injected = false;
    fs.readFileSync = function (target, ...args) {
      if (!injected && (String(target) === f.lock || String(target) === f.owner)) {
        injected = true;
        throw Object.assign(new Error(`synthetic EPERM ${shape}`), { code: 'EPERM' });
      }
      return read.call(this, target, ...args);
    };
    try {
      const id = await instanceId(f.dir);
      assert.match(id, /^[0-9a-f]{32}$/);
      assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8')).id, id);
      assert.equal(fs.existsSync(f.lock), false, `${shape}: lock released`);
    } finally { fs.readFileSync = read; }
  }
});

test('transient EPERM on the final lock inspection does not abandon our lock', async t => {
  const dir = fs.realpathSync.native(await mkdtemp(path.join(tmpdir(), 'lock-final-lstat-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'instance.json'), lock = file + '.repair.lock';
  fs.writeFileSync(file, '{broken');
  const originalLstat = fs.lstatSync, originalRename = fs.renameSync;
  let quarantined = false, inspections = 0, injected = false;
  fs.renameSync = function (from, to, ...args) {
    const result = originalRename.call(this, from, to, ...args);
    if (String(from) === file && String(to).startsWith(file + '.invalid-')) quarantined = true;
    return result;
  };
  fs.lstatSync = function (target, ...args) {
    if (String(target) === lock && quarantined && ++inspections === 2) {
      injected = true;
      throw Object.assign(new Error('synthetic EPERM final lstat'), { code: 'EPERM' });
    }
    return originalLstat.call(this, target, ...args);
  };
  try {
    const id = await instanceId(dir);
    await pause(150);
    assert.equal(injected, true);
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).id, id);
    assert.equal(fs.existsSync(lock), false, 'own lock must not be abandoned');
  } finally {
    fs.lstatSync = originalLstat;
    fs.renameSync = originalRename;
  }
});

// #497: recovering a lock reads it, then checks whether its owner is alive. The owner may finish and another
// process may take the lock in between: what is removed must still be the lock that was judged.
for (const shape of ['file', 'directory']) test(`recovering a ${shape} lock never removes the one that replaced it`, async t => {
  const f = await fixture(t, shape), kill = process.kill, gone = 2 ** 30;
  const fresh = JSON.stringify({ pid: process.pid, createdAt: Date.now(), token: 'another-process' });
  fs.writeFileSync(f.owner, JSON.stringify({ pid: gone, createdAt: Date.now(), token: 'finished' }));
  let swapped = false;
  process.kill = function (pid, signal) {
    if (pid !== gone) return kill.call(this, pid, signal);
    if (!swapped) { swapped = true; fs.writeFileSync(f.owner, fresh); }
    throw Object.assign(new Error('synthetic ESRCH'), { code: 'ESRCH' });
  };
  let job;
  try {
    job = instanceId(f.dir, { delay: async () => {} });
    while (!swapped) await pause(1);
    await pause(60);
    assert.equal(fs.readFileSync(f.owner, 'utf8'), fresh, 'the new owner keeps its lock');
    assert.deepEqual(fs.readFileSync(f.file), f.corrupt, 'and nobody else touches the identity meanwhile');
  } finally {
    process.kill = kill;
    fs.rmSync(f.lock, { recursive: true, force: true });
    await job?.catch(() => {});
  }
  assert.match(await job, /^[0-9a-f]{32}$/);
});

for (const shape of ['file', 'directory']) for (const gone of shape === 'file' ? ['lock'] : ['owner.json', 'lock']) {
  test(`releasing a ${shape} lock whose ${gone} is already gone counts as released`, async t => {
    const dir = fs.realpathSync.native(await mkdtemp(path.join(tmpdir(), 'lock-release-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'instance.json'), lock = file + '.repair.lock', owner = shape === 'directory' ? path.join(lock, 'owner.json') : lock;
    fs.writeFileSync(file, '{broken');
    const unlink = fs.unlinkSync, rmdir = fs.rmdirSync, link = fs.promises.link;
    let removed = 0;
    if (shape === 'directory') fs.promises.link = async () => { throw Object.assign(new Error('synthetic EXDEV'), { code: 'EXDEV' }); };
    if (gone === 'lock' && shape === 'directory') fs.rmdirSync = function (target, ...args) {
      if (String(target) === lock && !removed++) rmdir.call(this, target);
      return rmdir.call(this, target, ...args);
    };
    else fs.unlinkSync = function (target, ...args) {
      if (String(target) === owner && !removed++) { unlink.call(this, target); if (shape === 'directory') rmdir(lock); }
      return unlink.call(this, target, ...args);
    };
    syncBuiltinESMExports();
    try {
      const id = await instanceId(dir);
      assert.ok(removed > 0, 'the race happened');
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).id, id);
      assert.equal(fs.existsSync(lock), false);
    } finally { fs.unlinkSync = unlink; fs.rmdirSync = rmdir; fs.promises.link = link; syncBuiltinESMExports(); }
  });
}

for (const shape of ['file', 'directory']) test(`releasing our ${shape} lock never removes the one that replaced it`, async t => {
  const f = await fixture(t, shape), kill = process.kill, link = fs.promises.link;
  fs.rmSync(f.lock, { recursive: true });
  if (shape === 'directory') fs.promises.link = async () => { throw Object.assign(new Error('synthetic EXDEV'), { code: 'EXDEV' }); };
  syncBuiltinESMExports();
  const fresh = JSON.stringify({ pid: process.ppid, createdAt: Date.now(), token: 'another-process' });
  let swapped = false;
  process.kill = function (pid, signal) {
    // the identity is already quarantined: this check belongs to the release
    if (!swapped && pid === process.pid && !fs.existsSync(f.file)) { swapped = true; fs.writeFileSync(f.owner, fresh); }
    return kill.call(this, pid, signal);
  };
  let job;
  try {
    job = instanceId(f.dir);
    while (!swapped) await pause(1);
    await pause(60);
    assert.equal(fs.readFileSync(f.owner, 'utf8'), fresh);
  } finally {
    process.kill = kill;
    fs.rmSync(f.lock, { recursive: true, force: true });
    await job?.catch(() => {});
    fs.promises.link = link; syncBuiltinESMExports();
  }
  assert.match(await job, /^[0-9a-f]{32}$/);
});
