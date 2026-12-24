// #237: the leak detector and the tempDir helper. Fixture test files run in child processes
// with their own TMPDIR (scripts/temp-leaks.mjs), so this file leaves nothing behind either.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { groupLeftovers, prefixOf } from '../scripts/temp-leaks.mjs';
import { tempDir } from './helpers/temp-dir.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'temp-leaks.mjs');
const HELPER = pathToFileURL(path.join(ROOT, 'test', 'helpers', 'temp-dir.mjs')).href;

const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' });

test('prefixOf drops the mkdtemp suffix; groupLeftovers counts per prefix', () => {
  assert.equal(prefixOf('held-case-AbC123'), 'held-case');
  assert.equal(prefixOf('egdev-int-x9Y8z7'), 'egdev-int');
  assert.deepEqual(groupLeftovers(['held-case-aaaaaa', 'held-case-bbbbbb', 'boot-cccccc']), { 'held-case': 2, boot: 1 });
});

test('a test file that leaves a temp dir is reported and exits 1; a clean one exits 0', async t => {
  const dir = await tempDir('antena-temp-leaks-fixture-', t);
  const leaky = path.join(dir, 'leaky.test.mjs');
  const clean = path.join(dir, 'clean.test.mjs');
  await writeFile(leaky, `import { test } from 'node:test'; import { mkdtemp } from 'node:fs/promises'; import { tmpdir } from 'node:os'; import path from 'node:path';
test('leaks', async () => { await mkdtemp(path.join(tmpdir(), 'leaky-probe-')); await mkdtemp(path.join(tmpdir(), 'leaky-probe-')); });\n`);
  await writeFile(clean, `import { test } from 'node:test'; import { writeFile } from 'node:fs/promises'; import path from 'node:path'; import { tempDir, tempDirSync } from ${JSON.stringify(HELPER)};
const fileDir = tempDirSync('clean-file-');
test('cleans', async t => { const d = await tempDir('clean-probe-', t); await writeFile(path.join(d, 'x'), 'x'); await writeFile(path.join(fileDir, 'y'), 'y'); });\n`);

  const bad = run('--concurrency=2', leaky, clean);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.equal(bad.stderr, '');
  assert.equal(bad.stdout, `LEAK ${leaky}: leaky-probe ×2\n2 files, 1 leaving temp entries behind\n`);

  const good = run(clean);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.stdout, '1 files, 0 leaving temp entries behind\n');
  assert.deepEqual((await readdir(dir)).sort(), ['clean.test.mjs', 'leaky.test.mjs']);
});

test('without files it prints usage and exits 2', () => {
  const r = run();
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'usage: node scripts/temp-leaks.mjs [--concurrency=2] [--keep] <test files...>\n');
});
