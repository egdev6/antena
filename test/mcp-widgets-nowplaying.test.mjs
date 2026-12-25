import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

const MCP = fileURLToPath(new URL('../src/mcp.mjs', import.meta.url));

async function rpc(base, method, params) {
  const child = spawn(process.execPath, [MCP], {
    env: { ...process.env, ANTENA_URL: base, ANTENA_NO_EMBED: '1' },
    signal: AbortSignal.timeout(7000),
  });
  const closed = once(child, 'close');
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal(stderr, '');
  const message = JSON.parse(stdout);
  assert.deepEqual(message, { jsonrpc: '2.0', id: 1, result: message.result });
  return message.result;
}

async function fixture(t) {
  const dataDir = await tempDir('antena-mcp-now-playing-');
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {} });
  t.after(async () => { await app.closeHttp(); await settleApp(app); });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;
  const api = async (endpoint, method = 'GET', body) => {
    const response = await fetch(base + endpoint, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  await api('/api/config', 'PUT', { port });
  const callRaw = (name, args = {}) => rpc(base, 'tools/call', { name, arguments: args });
  const call = async (name, args) => {
    const result = await callRaw(name, args);
    assert.deepEqual(result, { content: [{ type: 'text', text: result.content[0].text }] });
    return JSON.parse(result.content[0].text);
  };
  return { base, api, call, callRaw };
}

test('MCP anuncia Ahora suena, sus campos visuales y el parámetro design para huecos', async () => {
  const { tools } = await rpc('http://127.0.0.1:1', 'tools/list');
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
  assert.ok(byName.editar_widget.inputSchema.properties.widget.enum.includes('nowPlaying'),
    'editar_widget debe anunciar la clave visual nowPlaying');
  assert.match(byName.editar_widget.description, /nowPlaying \(Ahora suena\): design \(card\|vinyl\|strip\), showAlbum, hidePaused, css/);
  assert.match(byName.ver_widgets.description, /Ahora suena/);
  for (const name of ['crear_overlay', 'editar_overlay']) {
    assert.match(byName[name].description, /nowplaying\(design:card\|vinyl\|strip\)/);
  }
});

test('MCP lista el enlace de Ahora suena, aplica los cambios visuales y rechaza diseños no válidos', async t => {
  const { base, api, call, callRaw } = await fixture(t);
  const initial = await call('ver_widgets');
  assert.equal(initial.urls.ahoraSuena, base + '/widget/nowplaying');
  assert.deepEqual(initial.config.nowPlaying, { design: 'card', showAlbum: true, hidePaused: true, css: '' });

  const cambios = { design: 'vinyl', showAlbum: false, hidePaused: false, css: '.root { opacity: .8; }' };
  const edit = changes => call('editar_widget', { widget: 'nowPlaying', cambios: changes });
  assert.deepEqual((await edit(cambios)).widgets.nowPlaying, cambios);
  assert.deepEqual((await call('ver_widgets')).config.nowPlaying, cambios);
  assert.deepEqual((await edit({ design: 'strip' })).widgets.nowPlaying, { ...cambios, design: 'strip' });

  const before = await api('/api/config');
  const { persistence } = await api('/api/status');
  assert.deepEqual(await callRaw('editar_widget', { widget: 'nowPlaying', cambios: { design: 'layout', css: 'p{}' } }), {
    content: [{ type: 'text', text: 'Error: widgets.nowPlaying.design: se esperaba uno de: card, vinyl, strip' }], isError: true,
  });
  assert.deepEqual(await api('/api/config'), before);
  assert.deepEqual((await api('/api/status')).persistence, persistence);
  assert.deepEqual(before.nowPlaying, { source: 'off', mbxhubUrl: 'http://127.0.0.1:8080' });
});

test('MCP sigue anunciando y editando el widget ticker', async t => {
  const { base, call } = await fixture(t);
  const { urls, config } = await call('ver_widgets');
  assert.equal(urls.ticker, base + '/widget/ticker');
  const cambios = { label: 'Apoyos de prueba' };
  const ticker = { ...config.ticker, ...cambios };
  assert.deepEqual((await call('editar_widget', { widget: 'ticker', cambios })).widgets.ticker, ticker);
  assert.deepEqual((await call('ver_widgets')).config.ticker, ticker);
});
