import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SERVER = new URL('../src/server.mjs', import.meta.url).href;
const CONFIG_PORT = 4567;
const PROGRAM = `
import net from 'node:net';
import { once } from 'node:events';
import { startServer } from ${JSON.stringify(SERVER)};
const { ephemeralPort, relisten } = JSON.parse(process.argv[1]);
const binds = [];
let bound;
const realListen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, callback) {
  binds.push({ port, host });
  // Observe the requested port without ever binding a fixed port on startup (including 4500).
  // A relisten can bind a fixed port only if this child had already been assigned that port.
  return realListen.call(this, port === bound ? bound : 0, host, () => {
    bound = this.address().port;
    callback();
  });
};
let banner;
const app = await startServer({
  handleSignals: false,
  ...(ephemeralPort ? { ephemeralPort: true } : {}),
  log: message => { if (message.startsWith('  Panel:')) banner = message; },
});
const state = () => ({ port: app.port, bound: app.server.address().port });
const initial = state();
let rebound;
if (relisten) {
  await app.store.patchConfig({ access: { lan: true } });
  const listening = once(app.server, 'listening');
  app.emit('relisten');
  await listening;
  rebound = state();
}
process.exitCode = await app.close();
console.log(JSON.stringify({ binds, initial, banner, rebound }));
`;

async function run(t, { port, configPort, ephemeralPort, relisten } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'antena-server-port-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  if (configPort !== undefined) await writeFile(path.join(dir, 'config.json'), JSON.stringify({ port: configPort }));
  const env = { ...process.env, ANTENA_DATA: dir, ANTENA_MEDIA: path.join(dir, 'media'), ANTENA_PUSH_URL: '', ANTENA_PUSH_TOKEN: '' };
  delete env.ANTENA_DESKTOP; delete env.PORT;
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID; delete env.NODE_OPTIONS;
  if (port !== undefined) env.PORT = port;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', PROGRAM, JSON.stringify({ ephemeralPort, relisten })], {
    env, encoding: 'utf8', timeout: 10000,
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(child.stderr, '');
  return JSON.parse(child.stdout);
}

for (const [name, options, expected] of [
  ['sin PORT ni configuración, intenta 4500', {}, 4500],
  ['sin PORT, usa el puerto configurado', { configPort: CONFIG_PORT }, CONFIG_PORT],
  ['con PORT vacío, usa el puerto configurado aun con modo efímero', { port: '', configPort: CONFIG_PORT, ephemeralPort: true }, CONFIG_PORT],
  ['un PORT distinto de cero sigue prevaleciendo sobre la configuración', { port: '4321', configPort: CONFIG_PORT, ephemeralPort: true }, 4321],
  ['startServer sin opt-in conserva el puerto configurado con PORT=0', { port: '0', configPort: CONFIG_PORT }, CONFIG_PORT],
]) {
  test(name, async t => {
    const { binds } = await run(t, options);
    assert.deepEqual(binds, [{ port: expected, host: '127.0.0.1' }]);
  });
}

test('PORT=0 con opt-in publica el puerto efímero real en app.port y en el banner', async t => {
  const { binds, initial, banner } = await run(t, { port: '0', configPort: CONFIG_PORT, ephemeralPort: true });
  assert.deepEqual(binds, [{ port: 0, host: '127.0.0.1' }]);
  assert.ok(Number.isInteger(initial.bound) && initial.bound > 0);
  assert.equal(initial.port, initial.bound);
  assert.equal(banner, `  Panel:   http://127.0.0.1:${initial.bound}/`);
});

test('activar LAN tras un arranque efímero vuelve a escuchar en el mismo puerto real', async t => {
  const { binds, initial, rebound } = await run(t, { port: '0', configPort: CONFIG_PORT, ephemeralPort: true, relisten: true });
  assert.deepEqual(binds, [{ port: 0, host: '127.0.0.1' }, { port: initial.bound, host: '0.0.0.0' }]);
  assert.deepEqual(rebound, { port: initial.bound, bound: initial.bound });
});
