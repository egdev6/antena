import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { stat } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { closeChrome, openChromePage } from './helpers/react-browser.mjs';

// Run in a real Node child in place of Chrome, without platform-specific shell wrappers.
function devToolsFixture(profile, stall) {
  const { createHash } = require('node:crypto');
  const { writeFileSync } = require('node:fs');
  const { createServer } = require('node:http');
  const { join } = require('node:path');
  const server = createServer((req, res) => {
    if (req.url !== '/json/list') return res.writeHead(404).end();
    if (stall === 'list') { process.send('list'); return; }
    res.end(JSON.stringify([{ type: 'page', url: 'about:blank',
      webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/page/fixture` }]));
  });
  server.on('upgrade', (req, socket) => {
    if (stall === 'upgrade') { process.send('upgrade'); return; }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // Observe the first CDP frame without replying to any of them.
    socket.once('data', () => process.send('cdp'));
    process.on('message', message => {
      if (message === 'close') socket.end(Buffer.of(0x88, 2, 0x03, 0xe8)); // WebSocket close, status 1000.
      if (message === 'disconnect') socket.destroy();
    });
  });
  server.listen(0, '127.0.0.1', () => writeFileSync(join(profile, 'DevToolsActivePort'), String(server.address().port)));
}

function fakeChrome(t, stall, onStall) {
  const spawn = childProcess.spawn;
  let child, profile, chrome, reached, closed = false, spawnCallbacks = 0;
  t.mock.method(childProcess, 'spawn', (bin, args, options) => {
    if (bin !== 'fixture-chrome') return spawn(bin, args, options);
    const profileArg = '--user-data-dir=';
    profile = args.find(arg => arg.startsWith(profileArg)).slice(profileArg.length);
    child = spawn(process.execPath, ['--input-type=commonjs', '-e', `(${devToolsFixture})(...process.argv.slice(1))`, '--', profile, stall],
      { ...options, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    child.once('close', () => { closed = true; });
    child.once('message', stage => { reached = stage; onStall(child, chrome); });
    return child;
  });
  syncBuiltinESMExports();
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    // Even the old launcher (no onSpawn or cancellation) must be cleaned up on test timeout.
    if (child) await closeChrome(chrome ?? { child, profile });
  });
  return {
    open: signal => openChromePage('fixture-chrome', 'about:blank', {
      signal,
      onSpawn(spawned) {
        assert.equal(reached, undefined, 'onSpawn runs before DevTools starts handling requests');
        spawnCallbacks++;
        chrome = spawned;
      },
    }),
    async assertClosed() {
      assert.equal(reached, stall, 'the fixture reached the intended stall');
      assert.equal(spawnCallbacks, 1);
      assert.equal(chrome.child, child);
      assert.equal(chrome.profile, profile);
      assert.equal(closed, true, 'startup rejection waits for the real child close event');
      assert.ok(child.exitCode !== null || child.signalCode !== null, 'the spawned process has exited');
      assert.deepEqual(child.stdio.slice(0, 3).map(stream => stream.destroyed), [true, true, true]);
      await assert.rejects(stat(profile), { code: 'ENOENT' });
    },
  };
}

for (const [stall, phase] of [['list', '/json/list response'], ['cdp', 'CDP reply']]) {
  test(`the startup deadline bounds a stalled ${phase} and awaits Chrome cleanup`, { timeout: 10000 }, async t => {
    // Advance only the startup deadline, once the real request has reached the fixture.
    const deadline = new AbortController();
    const reason = new DOMException('fixture startup deadline elapsed', 'TimeoutError');
    const budgets = [];
    t.mock.method(AbortSignal, 'timeout', ms => { budgets.push(ms); return deadline.signal; });
    const fixture = fakeChrome(t, stall, () => deadline.abort(reason));
    await assert.rejects(fixture.open(), error => error === reason && error.cleanupError === undefined);
    assert.deepEqual(budgets, [40000], 'one deadline within the existing 30 s port + 10 s page budget');
    await fixture.assertClosed();
  });
}

test('caller abort interrupts a stalled WebSocket upgrade and awaits Chrome cleanup', { timeout: 10000 }, async t => {
  const caller = new AbortController();
  const reason = new Error('fixture caller aborted startup');
  const fixture = fakeChrome(t, 'upgrade', () => caller.abort(reason));
  await assert.rejects(fixture.open(caller.signal), error => error === reason && error.cleanupError === undefined);
  await fixture.assertClosed();
});

for (const [action, message] of [['close', 'closed'], ['disconnect', 'error']]) {
  test(`DevTools WebSocket ${message} rejects all pending commands and startup awaits Chrome cleanup`, { timeout: 10000 }, async t => {
    let second;
    const fixture = fakeChrome(t, 'cdp', (child, chrome) => {
      if (chrome?.cdp) {
        second = chrome.cdp.send('Page.enable');
        second.catch(() => {}); // The socket may close before the startup assertion returns.
      }
      child.send(action);
    });
    const socketFailure = error => {
      assert.equal(error.message, `Chrome DevTools WebSocket ${message}`);
      assert.equal(error.cleanupError, undefined);
      return true;
    };
    await assert.rejects(fixture.open(), socketFailure);
    assert.ok(second, 'a second command was pending when the socket failed');
    await assert.rejects(second, socketFailure);
    await fixture.assertClosed();
  });
}
