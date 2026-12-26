// #237: closing the fake Meld must also drop upgraded WebSockets, which http.Server forgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeMeld } from './helpers/fake-meld.mjs';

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
