// #237: every test removes what it creates. tempDir() creates a directory under os.tmpdir() and
// registers its removal on the test context `t` (or on the file's root `after` hook when no
// context is given). Callers that start an app on the directory must stop it, and let its
// pending writes settle (app.store.chain), before the hook runs: removal runs once, without
// retries, so a late writer shows up as a failure instead of a hidden leftover.
import { after } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Registered when the helper is first imported (top level of a test file), so it is a hook of
// the file's root, not of whichever test happens to create the first directory.
const fileLevel = new Set();
after(async () => { for (const d of fileLevel) await rm(d, { recursive: true, force: true }); fileLevel.clear(); });
const register = (t, dir) => {
  if (t) t.after(() => rm(dir, { recursive: true, force: true }));
  else fileLevel.add(dir);
  return dir;
};

/** mkdtemp under os.tmpdir(), removed after `t` (or after the whole file without `t`). */
export async function tempDir(prefix, t) {
  return register(t, await mkdtemp(path.join(tmpdir(), prefix)));
}

/** Synchronous variant for module-level setup (env vars read at import time). */
export function tempDirSync(prefix, t) {
  return register(t, mkdtempSync(path.join(tmpdir(), prefix)));
}

/**
 * Waits for an app's pending writes into its data dir (alert actions, the session file, the
 * interactive state, the store queue). Call it after the server is closed and before the dir is
 * removed: a write landing after removal recreates the directory and leaks it.
 */
export async function settleApp(app) {
  app.timers?.stop?.();
  await app.engine?.drainActions?.().catch(() => {});
  await app.session?.flush?.();
  await app.interactive?.flush?.();
  await app.store?.chain;
}
