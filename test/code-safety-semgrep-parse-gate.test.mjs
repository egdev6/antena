// Run behavior tests without importing/executing repository fixture sources or a scanner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('Python parse gate behavior suite (Python 3 required)', () => {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const script = fileURLToPath(new URL('../tools/code-safety/semgrep-parse-gate.test.py', import.meta.url));
  // Verbose: a cut or failed run then names the case it was in (#237, slow Windows runner).
  const result = spawnSync(python, ['-B', script, '-v'], {
    encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024, shell: false,
  });
  const output = (result.stdout || '') + (result.stderr || '');
  assert.equal(result.error, undefined, `${result.error?.message}\n${output}`);
  assert.equal(result.status, 0, output);
});
