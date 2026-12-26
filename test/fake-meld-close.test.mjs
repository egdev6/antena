// #237, #481: closing a fake server must also drop upgraded WebSockets, which http.Server forgets,
// and any stranger that reached its port, such as a page left open by an older run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { fakeMeld } from './helpers/fake-meld.mjs';
import { fakeObs } from './helpers/fake-obs.mjs';

test('fake Meld: close() ends a client that never says goodbye', { timeout: 5000 }, async () => {
  const meld = fakeMeld();
  await new Promise(resolve => meld.server.listen(0, '127.0.0.1', resolve));
  const client = new WebSocket(`ws://127.0.0.1:${meld.server.address().port}`);
  await new Promise(resolve => client.addEventListener('open', resolve, { once: true }));
  const closed = new Promise(resolve => client.addEventListener('close', resolve, { once: true }));
  await meld.close();
  await closed;
  assert.equal(meld.server.listening, false);
});

// A stranger holds two connections: an unanswered HTTP request and an open WebSocket.
async function stranger(t, port) {
  const open = async lines => {
    const socket = net.connect(port, '127.0.0.1');
    t.after(() => socket.destroy());
    socket.on('error', () => {});
    const closed = new Promise(resolve => socket.once('close', resolve));
    await new Promise(resolve => socket.once('connect', resolve));
    socket.resume();
    socket.write([...lines, 'Host: 127.0.0.1', '', ''].join('\r\n'));
    return { socket, closed };
  };
  const held = [await open(['GET /api/state HTTP/1.1']),
    await open(['GET /api/stream HTTP/1.1', 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`])];
  return () => Promise.all(held.map(connection => connection.closed));
}

for (const [name, create, close] of [
  ['fake Meld: close()', fakeMeld, fake => fake.close()],
  ['fake Meld: server.close(), as most tests call it', fakeMeld, fake => new Promise(resolve => fake.server.close(resolve))],
  ['fake OBS: close()', fakeObs, fake => fake.close()],
]) test(`${name} ends with a stranger connected`, { timeout: 5000 }, async t => {
  const fake = create();
  const reached = Promise.all(['request', 'upgrade'].map(name => new Promise(resolve => fake.server.once(name, resolve))));
  await new Promise(resolve => fake.server.listen(0, '127.0.0.1', resolve));
  const gone = await stranger(t, fake.server.address().port);
  await reached;
  await close(fake);
  await gone();
  assert.equal(fake.server.listening, false);
});
