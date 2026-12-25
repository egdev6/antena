import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

test('activating a look saved before «Ahora suena» fills only its block; other missing blocks stay as before', async t => {
  const dataDir = await tempDir('antena-themes-legacy-');
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {} });
  t.after(async () => { await app.closeHttp(); await settleApp(app); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const { port } = app.server.address();
  assert.notEqual(port, 4500);
  const call = async (method, url, body, headers) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    const result = await res.json();
    assert.equal(res.status, 200, `${method} ${url}: ${JSON.stringify(result)}`);
    return result;
  };
  const relevant = ({ nowPlaying, interview, viewers }) => ({ nowPlaying, interview, viewers });
  const defaults = (await call('GET', '/api/widgets')).widgets;
  assert.deepEqual(defaults.nowPlaying, { design: 'card', showAlbum: true, hidePaused: true, css: '' });

  const { theme } = await call('POST', '/api/themes/duplicate', { from: 'normal', name: 'Tema antiguo' });
  const file = await call('GET', '/api/config/export?format=json');
  const savedWidgets = config => config.themes.saved.find(({ id }) => id === theme.id).look.widgets;
  const legacy = savedWidgets(file.config);
  assert.deepEqual(legacy, defaults, 'new looks still include all widget blocks');
  delete legacy.nowPlaying;
  delete legacy.interview;
  const preview = await call('POST', '/api/config/import/preview', file);
  await call('POST', '/api/config/import', file, { 'x-config-fingerprint': preview.fingerprint });
  assert.deepEqual(savedWidgets((await call('GET', '/api/config/export?format=json')).config), legacy, 'inactive legacy looks are not rewritten');

  const { widgets: customized } = await call('PUT', '/api/widgets', {
    nowPlaying: { design: 'vinyl', showAlbum: false, hidePaused: false, css: '.art{opacity:.5}' },
    interview: { css: '.avatar{opacity:.5}' },
    viewers: { showPeak: true },
  });
  assert.deepEqual(await call('POST', `/api/themes/${theme.id}/activate`), { theme: { ...theme, active: true } });
  const { widgets } = await call('GET', '/api/widgets');
  const state = await call('GET', '/api/state');
  // nowPlaying gets its defaults (#465); an older missing block (interview) stays absent, exactly as on main.
  const expected = { nowPlaying: defaults.nowPlaying, interview: undefined, viewers: defaults.viewers };
  assert.deepEqual({ widgets: relevant(widgets), state: relevant(state.widgets.widgets), config: relevant(state.config.widgets) },
    { widgets: expected, state: expected, config: expected });
  assert.equal(Object.hasOwn(widgets, 'interview'), false);

  await call('POST', '/api/themes/normal/activate');
  assert.deepEqual((await call('GET', '/api/widgets')).widgets, customized, 'switching back restores present blocks unchanged');
});
