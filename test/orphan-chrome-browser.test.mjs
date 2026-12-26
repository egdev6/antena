// #481: a test process that dies, even from SIGKILL, must take its own Chrome with it and no other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { closeAll, closeChrome, findChrome, openChromePage } from './helpers/react-browser.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';

const owner = fileURLToPath(new URL('./helpers/chrome-owner-child.mjs', import.meta.url));
// POSIX: the negative pid is the whole group, so a surviving renderer or network process counts too.
const target = pid => (process.platform === 'win32' ? pid : -pid);
const alive = pid => { try { process.kill(target(pid), 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };

test('SIGKILL on a test process leaves none of its Chrome running and spares any other', { timeout: 90000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('no local Chrome; set CHROME_PATH to run the browser test');
  let bystander, owned;
  const child = fork(owner, [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: [] });
  t.after(() => closeAll(() => child.kill('SIGKILL'), () => bystander && closeChrome(bystander), async () => {
    if (!owned) return;
    if (alive(owned.pid)) process.kill(target(owned.pid), 'SIGKILL');
    await rm(owned.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // nobody else is left to remove it
  }));
  bystander = await openChromePage(bin, 'about:blank');
  [owned] = await once(child, 'message');
  assert.equal(alive(owned.pid), true, 'the page is open before the kill');

  child.kill('SIGKILL');
  await once(child, 'exit');
  for (let i = 0; i < 100 && alive(owned.pid); i++) await delay(100);
  assert.equal(alive(owned.pid), false, 'no process of that Chrome survives');
  assert.equal(alive(bystander.child.pid), true, 'a Chrome opened by another process keeps running');
  assert.equal(await evaluateChrome(bystander.cdp, '1 + 1'), 2, 'and still answers');
});
