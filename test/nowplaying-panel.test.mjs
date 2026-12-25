import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build, stop } from 'esbuild';

const origin = 'http://127.0.0.1:1';
let renderPage;

// Render the real panel with public config/status snapshots, without a browser or any external service.
test.before(async () => {
  globalThis.location = new URL(origin);
  const result = await build({
    stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx', contents: `
      import { renderToStaticMarkup } from 'react-dom/server';
      import { live } from './app/src/lib/live';
      import { Widgets } from './app/src/panel/views/Widgets';
      export function render(parts, state) {
        live.update(() => state);
        return renderToStaticMarkup(<Widgets parts={parts} />);
      }
    ` },
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', write: false,
  });
  const module = { exports: {} };
  const require = createRequire(import.meta.url);
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(module, module.exports, require);
  const react = require('react');
  const useStore = react.useSyncExternalStore;
  renderPage = (...args) => {
    // The browser-only SaveBar store has no server getter; use its current snapshot here.
    const shim = mock.method(react, 'useSyncExternalStore', (sub, get, getOnServer = get) => useStore(sub, get, getOnServer));
    try { return module.exports.render(...args); }
    finally { shim.mock.restore(); }
  };
});
test.after(() => { delete globalThis.location; stop(); });

const MBXHUB = 'http://127.0.0.1:8080';
const status = (source, state = 'idle', error = null, account = null) => ({ source, state, error, account });
const render = ({
  name = 'nowplaying', source = 'off', mbxhubUrl = MBXHUB, playback = status(source), visual,
} = {}) => renderPage(name ? ['widgets', name] : ['widgets'], {
  config: { nowPlaying: { source, mbxhubUrl }, widgets: { nowPlaying: visual } },
  status: { overlays: 0, nowPlaying: playback },
});
const has = (html, expected) => assert.ok(html.includes(expected), `falta ${expected}`);
const lacks = (html, unexpected) => assert.ok(!html.includes(unexpected), `no debe mostrar ${unexpected}`);
const radio = (html, label) => html.match(new RegExp(`<button[^>]*role="radio"[^>]*aria-checked="(true|false)"[^>]*>${label}</button>`))?.[1];
const checkbox = (html, label) => html.match(new RegExp(`<label class="switch"[^>]*><input([^>]*)/><i></i>${label}</label>`))?.[1];

test('el catálogo incluye Ahora suena y cuenta las tarjetas que muestra', () => {
  const html = render({ name: '' });
  has(html, 'href="#/widgets/nowplaying" aria-label="Abrir Ahora suena"');
  has(html, '/widget/nowplaying');
  const groups = [...html.matchAll(/<section class="lv-group"[^>]*>([\s\S]*?)<\/section>/g)];
  assert.equal(groups.length, 2);
  const counts = groups.map(([, group]) => {
    const count = (group.match(/<article class="lv-card\b/g) || []).length;
    has(group, `<span class="n">${count}</span>`);
    return count;
  });
  has(html, `Configurar · ${counts.reduce((sum, count) => sum + count, 0)} widgets`);
});

test('la página ofrece una fuente limpia, una demo, los tres diseños, visibilidad y CSS', () => {
  const off = render();
  has(off, `<code>${origin}/widget/nowplaying</code>`);
  has(off, '1920×1080');
  has(off, 'src="/widget/nowplaying?demo"');
  assert.equal(radio(off, 'Desactivado'), 'true');
  assert.equal(radio(off, 'MusicBee'), 'false');
  assert.equal(radio(off, 'Spotify'), 'false');
  lacks(off, 'URL del complemento de MusicBee');
  lacks(off, '#/conexiones/spotify');
  assert.equal(radio(off, 'A · Tarjeta glow'), 'true');
  assert.equal(radio(off, 'B · Portada y vinilo'), 'false');
  assert.equal(radio(off, 'C · Cinta inferior'), 'false');
  assert.ok(checkbox(off, 'Mostrar álbum')?.includes('checked=""'));
  assert.ok(checkbox(off, 'Ocultar en pausa')?.includes('checked=""'));
  const cssHelp = off.match(/<p class="css-help">([\s\S]*?)<\/p>/)?.[1] ?? '';
  for (const selector of ['.root', '.track', '.art', '.track-title', '.track-artist', '.track-album']) {
    has(cssHelp, `<code>${selector}</code>`);
  }

  const css = '.root { opacity: .8; }';
  const vinyl = render({ visual: { design: 'vinyl', showAlbum: false, hidePaused: false, css } });
  assert.equal(radio(vinyl, 'B · Portada y vinilo'), 'true');
  assert.equal(checkbox(vinyl, 'Mostrar álbum')?.includes('checked=""'), false);
  assert.equal(checkbox(vinyl, 'Ocultar en pausa')?.includes('checked=""'), false);
  has(vinyl, `>${css}</textarea>`);
  assert.equal(radio(render({ visual: { design: 'strip' } }), 'C · Cinta inferior'), 'true');
});

test('MusicBee muestra la URL guardada y distingue una pausa de una pérdida de conexión', () => {
  const connected = render({ source: 'musicbee', playback: status('musicbee', 'paused') });
  assert.equal(radio(connected, 'MusicBee'), 'true');
  has(connected, 'URL del complemento de MusicBee');
  has(connected, 'Dirección local del complemento de Antena para MusicBee. Meld no se conecta a esta URL.');
  lacks(connected, 'MBXHub');
  has(connected, `value="${MBXHUB}"`);
  has(connected, '>Conectado</span>');
  lacks(connected, '#/conexiones/spotify');

  const mbxhubUrl = 'http://192.168.10.5:8081';
  const error = 'No se pudo conectar con el complemento de MusicBee.';
  const disconnected = render({ source: 'musicbee', mbxhubUrl, playback: status('musicbee', 'idle', error) });
  has(disconnected, `value="${mbxhubUrl}"`);
  has(disconnected, '>Sin conexión</span>');
  has(disconnected, `${error} Abre MusicBee, activa el complemento de Antena y revisa la URL.`);
  lacks(disconnected, 'MBXHub');
});

test('Spotify enlaza a Conexiones y muestra el estado de la cuenta y los errores de lectura', () => {
  const unlinked = render({ source: 'spotify' });
  assert.equal(radio(unlinked, 'Spotify'), 'true');
  has(unlinked, 'href="#/conexiones/spotify"');
  has(unlinked, '>No conectada</span>');
  has(unlinked, '>Conectar Spotify</a>');
  lacks(unlinked, 'URL del complemento de MusicBee');

  const account = 'Cuenta <local>';
  const linked = render({ source: 'spotify', playback: status('spotify', 'idle', null, account) });
  has(linked, '>Cuenta conectada</span>');
  has(linked, 'Cuenta &lt;local&gt;');
  has(linked, 'href="#/conexiones/spotify"');

  const error = 'No se pudo leer la reproducción de Spotify.';
  const offline = render({ source: 'spotify', playback: status('spotify', 'idle', error, account) });
  has(offline, '>Sin conexión</span>');
  has(offline, 'Cuenta &lt;local&gt;');
  has(offline, error);

  const pending = render({ source: 'spotify', playback: status('musicbee', 'idle', 'Error anterior de MusicBee') });
  has(pending, '>Pendiente de guardar</span>');
  lacks(pending, 'Error anterior de MusicBee');
  lacks(pending, '>No conectada</span>');

  const pendingLinked = render({ source: 'spotify', playback: status('musicbee', 'idle', 'Error anterior de MusicBee', account) });
  has(pendingLinked, '>Cuenta conectada</span>');
  has(pendingLinked, 'Cuenta &lt;local&gt;');
  lacks(pendingLinked, 'Error anterior de MusicBee');
});

test('Últimos conserva su página y sus enlaces de emisión y de vista previa', () => {
  const html = render({ name: 'latest' });
  has(html, 'href="#/widgets/latest" aria-label="Abrir Últimos"');
  has(html, `<code>${origin}/widget/latest</code>`);
  has(html, 'src="/widget/latest?demo"');
  has(html, 'CSS de «últimos»');
});
