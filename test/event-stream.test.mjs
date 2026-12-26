// #237: an unread SSE body can be garbage-collected, and the app then sees the overlay leave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import v8 from 'node:v8';
import vm from 'node:vm';
import { openEventStream } from './helpers/event-stream.mjs';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

test('event stream helper: survives garbage collection and ends only on close()', async t => {
  let left = false, gone;
  const closed = new Promise(resolve => { gone = resolve; });
  const server = http.createServer((req, res) => {
    res.on('close', () => { left = true; gone(); });
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: status\ndata: {}\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const close = await (async () => (await openEventStream(`http://127.0.0.1:${server.address().port}`)).close)();
  for (let i = 0; i < 20; i++) { gc(); await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(left, false, 'the stream must outlive garbage collection');
  await close();
  await closed;
});
