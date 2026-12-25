import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { release } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildPlugin, compiler, zipPlugin } from '../integrations/musicbee/build.mjs';
import { NowPlaying } from '../src/now-playing.mjs';
import { tempDir } from './helpers/temp-dir.mjs';

const exec = promisify(execFile);
const win = process.platform === 'win32';
const wsl = process.platform === 'linux' && /microsoft/i.test(release());
const windows = win ? (process.env.SystemRoot ?? 'C:\\Windows') : '/mnt/c/Windows';
const probe = wsl && compiler ? spawnSync(compiler, ['/?'], { timeout: 5000 }) : null;
const supported = win || probe?.status === 0;
const skip = 'Requires the Windows .NET Framework compiler (csc.exe)';
const hostSource = fileURLToPath(new URL('./fixtures/musicbee/FakeHost.cs', import.meta.url));
const dll = 'mb_AntenaNowPlaying.dll';
const png = Buffer.from('89504e470d0a1a0a', 'hex');

async function run(command, args) {
  try {
    return await exec(command, args, { timeout: 30_000, windowsHide: true });
  } catch (error) {
    throw new Error(`${error.message}\n${error.stdout || ''}`, { cause: error });
  }
}

async function convert(flag, file) {
  if (win) return file;
  return (await run('wslpath', [flag, file])).stdout.trim();
}

async function windowsTemp(t) {
  if (win) return tempDir('antena-musicbee-', t);
  const { stdout } = await exec('cmd.exe', ['/d', '/c', 'echo %TEMP%'], { cwd: '/mnt/c', timeout: 30_000 });
  const root = await convert('-u', stdout.trim().replace(/[\\/]$/, ''));
  const dir = await mkdtemp(path.join(root, 'antena-musicbee-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// WSL NAT has a different loopback. Curl on Windows performs the same HTTP
// request without opening a non-loopback listener or teaching Antena about WSL.
async function fetchThroughWindows(url, { method, signal }) {
  const { stdout } = await exec('curl.exe', [
    '-q', '--noproxy', '*', '--silent', '--show-error', '--include', '--max-time', '4',
    '--request', method, url,
  ], { encoding: 'buffer', signal, windowsHide: true });
  const end = stdout.indexOf('\r\n\r\n');
  assert.ok(end >= 0);
  const [statusLine, ...headerLines] = stdout.subarray(0, end).toString('latin1').split('\r\n');
  const status = Number(statusLine.split(' ')[1]);
  const headers = headerLines.map(line => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon), line.slice(colon + 1).trim()];
  });
  return new Response(stdout.subarray(end + 4), { status, headers });
}

test('MusicBee x86 fake host exercises the compiled plug-in and Antena reads it over HTTP', {
  timeout: 120_000, skip: supported ? false : skip,
}, async t => {
  assert.ok(compiler, 'Windows .NET Framework csc.exe must be present on Windows');
  const dir = await windowsTemp(t);
  const windowsDir = await convert('-w', dir);
  // .NET Framework can restrict assembly loading from WSL shares.
  assert.equal(buildPlugin(dir), path.join(dir, dll));
  // The release ZIP holds only the DLL, at its root. Windows' own tar reads it back.
  const zip = zipPlugin(path.join(dir, dll));
  assert.equal(zip, path.join(dir, 'mb_AntenaNowPlaying.zip'));
  const tar = path.join(windows, 'System32', 'tar.exe');
  const zipPath = await convert('-w', zip);
  assert.equal((await run(tar, ['-tf', zipPath])).stdout.trim(), dll);
  const { stdout: unzipped } = await exec(tar, ['-xOf', zipPath, dll], { encoding: 'buffer', timeout: 30_000, windowsHide: true });
  assert.deepEqual(unzipped, await readFile(path.join(dir, dll)));
  const exe = path.join(dir, 'FakeHost.exe');
  await run(compiler, [
    '/nologo', '/warnaserror+', '/langversion:5', '/platform:x86', '/r:System.Web.Extensions.dll',
    `/out:${await convert('-w', exe)}`, `/r:${await convert('-w', path.join(dir, dll))}`,
    await convert('-w', hostSource),
  ]);
  const child = spawn(exe, [windowsDir], { windowsHide: true, timeout: 45_000 });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {}); // The host may already have exited on a failed assertion.
  const closed = once(child, 'close');
  const lines = [];
  const output = createInterface({ input: child.stdout });
  try {
    const port = await (async () => {
      for await (const line of output) {
        lines.push(line);
        const ready = /^READY (\d+)$/.exec(line);
        if (ready) return Number(ready[1]);
      }
      assert.fail(`fake host exited before READY: ${stderr}`);
    })();
    assert.deepEqual(lines, ['HTTP, lifecycle and port checks passed', `READY ${port}`]);
    assert.equal(stderr, '');
    assert.ok(port >= 1024 && port !== 8080 && port !== 4500 && port !== 4600);
    const now = new NowPlaying({ fetch: wsl ? fetchThroughWindows : globalThis.fetch });
    try {
      const reading = new Promise((resolve, reject) => {
        now.on('change', snapshot => { if (snapshot.state === 'playing') resolve(snapshot); });
        now.on('status', status => { if (status.error) reject(new Error(status.error)); });
      });
      const timeout = new Promise((_, reject) => {
        const expiry = setTimeout(() => reject(new Error('Antena did not receive MusicBee playback')), 7000);
        expiry.unref();
        void reading.finally(() => clearTimeout(expiry)).catch(() => {});
      });
      now.start({ nowPlaying: { source: 'musicbee', mbxhubUrl: `http://127.0.0.1:${port}` } });
      const snapshot = await Promise.race([reading, timeout]);
      assert.match(snapshot.trackKey, /^[a-f0-9]{64}$/);
      assert.deepEqual({ ...snapshot, updatedAt: undefined }, {
        source: 'musicbee', state: 'playing', title: 'Canción "A" 🐝', artist: 'Artista', album: 'Álbum',
        trackKey: snapshot.trackKey, artwork: `/api/nowplaying/artwork?v=${snapshot.trackKey}`, updatedAt: undefined,
      });
      assert.deepEqual(now.artwork(), { bytes: png, contentType: 'image/png' });
      assert.deepEqual(now.status(), { source: 'musicbee', state: 'playing', error: null, account: null });
    } finally { now.stop(); }
  } finally {
    child.stdin.end();
    const [exit, signal] = await closed;
    assert.deepEqual([exit, signal, stderr], [0, null, '']);
  }
});
