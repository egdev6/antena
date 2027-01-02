// Teleprompter (#143): prueba de navegador del widget — regresión del render por párrafos.
// Un bloque con dos párrafos separados por una línea en blanco y una [nota] debe renderizar
// todas sus palabras, sin errores de página y con un <p> por párrafo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { closeAll, closeChrome, findChrome, openChromePage } from './helpers/react-browser.mjs';
import { evaluateChrome, waitChromeDom } from './helpers/chrome-dom.mjs';
import { tinyFont } from './helpers/tiny-font.mjs';

const dom = (c, expr) => evaluateChrome(c, expr);

async function start(t) {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local; define CHROME_PATH para ejecutar las pruebas de navegador');
  const dataDir = await mkdtemp(path.join(tmpdir(), 'egdev-tp-widget-'));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), log: () => {} });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { bin, app, base, close: async () => { app.teleprompter.stop(); app.meld.stop(); app.server.closeAllConnections(); app.server.close(); } };
}

test('widget teleprompter: párrafos múltiples renderizan todas las palabras, un p por párrafo y sin errores de página', { timeout: 120000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { base, close } = ctx;
  let page = null;
  try {
    // Bloque con 2 párrafos (línea en blanco entre medias) y una nota entre corchetes.
    const call = async (method, p, body) => {
      const r = await fetch(base + p, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      const d = await r.json(); if (!r.ok) throw Object.assign(new Error(d.error), { status: r.status }); return d;
    };
    const creado = await call('POST', '/api/teleprompter/scripts', {
      title: 'Regresión párrafos',
      blocks: [{ title: 'A', text: 'uno dos tres\n\ncuatro cinco [mira a cámara] seis' }],
    });
    const total = creado.script.total;
    assert.equal(total, 6, 'el guion de prueba tiene 6 palabras');

    page = await openChromePage(ctx.bin, 'about:blank');
    const c = page.cdp;
    // Colección de errores de página ANTES de que la página ejecute: el listener viaja con
    // addScriptToEvaluateOnNewDocument, así que captura también el primer render.
    await c.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__errores = []; addEventListener('error', e => window.__errores.push(String(e.message)));`,
    });
    const nav = await c.send('Page.navigate', { url: `${base}/widget/teleprompter` });
    assert.ok(!nav?.errorText, 'navegación al widget sin error');
    // render() terminado: hay tantas palabras como dice el snapshot del servidor.
    await waitChromeDom(c, `!!document.querySelector('.w')`, { timeoutMs: 15000 });
    await new Promise(r => setTimeout(r, 300));

    assert.equal(await dom(c, `document.querySelectorAll('.w').length`), total, 'todas las palabras están en el DOM');
    const primera = await dom(c, `document.querySelector('.p')?.textContent || ''`);
    assert.ok(primera.includes('uno') && primera.includes('tres'), 'las palabras del PRIMER párrafo están presentes');
    assert.equal(await dom(c, `document.querySelectorAll('.blk .p').length`), 2, 'un p.p por párrafo');
    assert.deepEqual(
      await dom(c, `Array.from(document.querySelector('.blk').children).map(el => el.tagName.toLowerCase() + (el.className ? '.' + el.className : ''))`),
      ['h3.bt', 'p.p', 'p.p'],
      'orden del bloque: título primero y después los párrafos',
    );
    assert.ok(await dom(c, `!!document.querySelector('.note')`), 'la [nota] se renderiza');

    const errores = await dom(c, `window.__errores || []`);
    assert.deepEqual(errores, [], 'sin errores de página capturados');
  } finally { await closeAll(() => page && closeChrome(page), close); }
});

// Note types: [VOZ: …], [GESTO: …] and [MIRA: …] get their own line; any other note stays as it was.
test('teleprompter widget: voice, gesture and gaze notes are told apart and untyped notes do not change', { timeout: 60000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { base, close } = ctx;
  let page = null;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  try {
    await call('POST', '/api/teleprompter/scripts', { title: 'Tipos', blocks: [
      { title: 'Tres', text: '[VOZ: baja el tono]\n[GESTO: abre las manos]\n[MIRA: izquierda, al gráfico]\nuno dos' },
      { title: 'Lados', text: '[mira: Derecha] tres [MIRA: arriba] cuatro [MIRA: a cámara] cinco [MIRA: derechazo] seis' },
      { title: 'Antiguas', text: '[mira a cámara] siete [PAUSA · enseñar] ocho [VOZ] nueve [VOZ: ] diez [Nota: VOZ: no] once' },
    ] });
    page = await openChromePage(ctx.bin, `${base}/widget/teleprompter`);
    const c = page.cdp;
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 11`, { timeoutMs: 15000 });
    const cues = await dom(c, `[...document.querySelectorAll('.cue')].map(el => ({
      kind: el.dataset.kind, label: el.querySelector('.cue-k').textContent, text: el.querySelector('.cue-t').textContent,
      dir: el.dataset.dir ?? null, icons: el.querySelectorAll('svg').length, color: getComputedStyle(el).color }))`);
    const voz = 'rgb(255, 178, 36)', gesto = 'rgb(45, 226, 196)', mira = 'rgb(138, 180, 255)';
    assert.deepEqual(cues, [
      { kind: 'voz', label: 'VOZ', text: 'baja el tono', dir: null, icons: 1, color: voz },
      { kind: 'gesto', label: 'GESTO', text: 'abre las manos', dir: null, icons: 1, color: gesto },
      { kind: 'mira', label: 'MIRA', text: 'izquierda, al gráfico', dir: 'izquierda', icons: 2, color: mira },
      { kind: 'mira', label: 'MIRA', text: 'Derecha', dir: 'derecha', icons: 2, color: mira },
      { kind: 'mira', label: 'MIRA', text: 'arriba', dir: 'arriba', icons: 2, color: mira },
      { kind: 'mira', label: 'MIRA', text: 'a cámara', dir: null, icons: 1, color: mira },
      { kind: 'mira', label: 'MIRA', text: 'derechazo', dir: null, icons: 1, color: mira },
    ]);
    assert.deepEqual(await dom(c, `[...document.querySelectorAll('.note')].map(el => el.textContent + ' ' + getComputedStyle(el).color)`),
      ['[mira a cámara]', '[PAUSA · enseñar]', '[VOZ]', '[VOZ:]', '[Nota: VOZ: no]'].map(x => `${x} rgb(255, 210, 63)`), 'untyped notes look as before');

    // each one alone on its line, with no blank line before the text that follows
    const rows = await dom(c, `(() => { const b = document.querySelector('.blk'), h = parseFloat(getComputedStyle(b).fontSize);
      const r = [...b.querySelectorAll('.cue')].map(el => el.getBoundingClientRect()), w = b.querySelector('.w').getBoundingClientRect();
      return { stacked: r.every((x, i) => !i || x.top >= r[i - 1].bottom), gap: (w.top - r.at(-1).bottom) / h }; })()`);
    assert.equal(rows.stacked, true);
    assert.ok(rows.gap >= 0 && rows.gap < 0.8, `no blank line after the notes (gap ${rows.gap})`);

    // a phone held upright: the text flows under the label instead of being squeezed beside it
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await waitChromeDom(c, `innerWidth === 390`);
    const tall = await dom(c, `[...document.querySelectorAll('.blk')[0].querySelectorAll('.cue')].map(el => Math.round(el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight)))`);
    assert.ok(tall.every(n => n <= 3), `at most three lines each, even with the wide fallback font, on a phone (${tall})`);

    // which way each arrow points on the page: its path goes from the tail to the tip
    const arrows = `[...document.querySelectorAll('.cue-dir')].map(svg => { const p = svg.querySelector('path'), m = p.getScreenCTM();
      const at = n => p.getPointAtLength(n).matrixTransform(m), a = at(0), b = at(p.getTotalLength());
      return [Math.sign(Math.round(b.x - a.x)), Math.sign(Math.round(b.y - a.y))]; })`;
    assert.deepEqual(await dom(c, arrows), [[-1, 0], [1, 0], [0, -1]], 'left, right and up as the reader sees them');
    await call('PUT', '/api/teleprompter/settings', { mirror: true });
    await waitChromeDom(c, `document.body.classList.contains('mirror')`);
    assert.deepEqual(await dom(c, arrows), [[1, 0], [-1, 0], [0, -1]], 'flipped together with the text, so the glass turns both back');
  } finally { await closeAll(() => page && closeChrome(page), close); }
});

// #489: the page can measure its rows before the font arrives; the font then wraps the text differently.
test('teleprompter widget: the row being read stays on the line when the font arrives late', { timeout: 60000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { app, base, close } = ctx;
  let page = null, held = [];
  const release = () => { for (const res of held) res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'no-store' }).end(tinyFont()); held = []; };
  // hold every font request until the test releases it
  const listeners = app.server.listeners('request');
  app.server.removeAllListeners('request');
  app.server.on('request', (req, res) => { if (req.url.startsWith('/fonts/')) held.push(res); else for (const listener of listeners) listener.call(app.server, req, res); });
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  try {
    const { script } = await call('POST', '/api/teleprompter/scripts', { title: 'Fuente tardía', blocks: [
      { title: 'Uno', text: 'Muy buenas a todos y bienvenidos al directo de hoy, que viene con muchas cosas nuevas para enseñar con calma.' },
      { title: 'Dos', text: '[VOZ: baja el tono, con calma y sin prisa]\nHoy abrimos el proyecto y vemos cómo trabaja con varios agentes a la vez.' },
    ] });
    await call('POST', '/api/teleprompter/control', { action: 'block', arg: '1' });
    page = await openChromePage(ctx.bin, 'about:blank');
    const c = page.cdp;
    const first = `document.querySelector('.w[data-i="${script.blocks[1].start}"]')`;
    const state = () => dom(c, `new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = ${first}.getBoundingClientRect();
      done({ off: Math.abs((row.top + row.bottom) / 2 - innerHeight * 0.46), top: ${first}.offsetTop });
    })))`);
    for (const [width, height, size] of [[390, 844, 30], [1280, 720, 38]]) {
      const where = `${width}x${height}, size ${size}`;
      await call('PUT', '/api/teleprompter/settings', { size });
      await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await c.send('Page.navigate', { url: `${base}/widget/teleprompter?late=${width}` });
      await waitChromeDom(c, `!!${first} && document.fonts.status === 'loading'`, { timeoutMs: 15000 });
      const before = await state();
      assert.ok(before.off <= 2, `${where}: on the line with the fallback font (${before.off} px off)`);
      release();
      await waitChromeDom(c, `document.fonts.status === 'loaded' && document.fonts.check('600 20px "EG Barlow"')`);
      const after = await state();
      assert.notEqual(after.top, before.top, `${where}: the font moves the row, so the case is real`);
      assert.ok(after.off <= 2, `${where}: still on the line once the font arrives (${after.off} px off)`);
    }
  } finally { release(); await closeAll(() => page && closeChrome(page), close); }
});

// Gaze arrows: the four sides and the four diagonals, in every accepted way of writing them.
test('teleprompter widget: gaze notes point to each side and diagonal, also mirrored', { timeout: 60000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { base, close } = ctx;
  let page = null;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  // text of the note → where the arrow points on the page, as [x, y]; null means no arrow
  const cases = [
    ['izquierda', [-1, 0]], ['Derecha, al gráfico', [1, 0]], ['arriba', [0, -1]], ['arriba del todo', [0, -1]],
    ['abajo', [0, 1]], ['ABAJO, a las notas', [0, 1]],
    ['arriba izquierda', [-1, -1]], ['arriba derecha', [1, -1]], ['abajo izquierda', [-1, 1]], ['abajo derecha', [1, 1]],
    ['arriba a la izquierda', [-1, -1]], ['Arriba a la Derecha, al reloj', [1, -1]], ['abajo a la izquierda', [-1, 1]], ['abajo a la derecha', [1, 1]],
    ['izquierda arriba', [-1, -1]], ['derecha arriba', [1, -1]], ['IZQUIERDA ABAJO', [-1, 1]], ['derecha abajo', [1, 1]],
    ['arriba-izquierda', [-1, -1]], ['derecha - abajo', [1, 1]],
    // a comma or another word ends the direction: the first one counts, as before
    ['izquierda, arriba del todo', [-1, 0]], ['arriba y luego derecha', [0, -1]], ['arriba derechazo', [0, -1]], ['izquierda derecha', [-1, 0]],
    ['a cámara', null], ['al público de arriba', null], ['derechazo', null], ['abajofirmante', null], ['diagonal', null],
  ];
  try {
    await call('POST', '/api/teleprompter/scripts', { title: 'Miradas', blocks: [{ title: 'A', text: cases.map(([note]) => `[MIRA: ${note}]`).join('\n') + '\nfin' }] });
    page = await openChromePage(ctx.bin, `${base}/widget/teleprompter`);
    const c = page.cdp;
    await waitChromeDom(c, `document.querySelectorAll('.cue').length === ${cases.length}`, { timeoutMs: 15000 });
    const read = () => dom(c, `[...document.querySelectorAll('.cue')].map(cue => {
      const p = cue.querySelector('.cue-dir path'), text = cue.querySelector('.cue-t').textContent;
      if (!p) return [text, null];
      const m = p.getScreenCTM(), at = n => p.getPointAtLength(n).matrixTransform(m), a = at(0), b = at(p.getTotalLength());
      return [text, [Math.sign(Math.round(b.x - a.x)), Math.sign(Math.round(b.y - a.y))]];
    })`);
    assert.deepEqual(await read(), cases);
    await call('PUT', '/api/teleprompter/settings', { mirror: true });
    await waitChromeDom(c, `document.body.classList.contains('mirror')`);
    assert.deepEqual(await read(), cases.map(([note, way]) => [note, way && [way[0] ? -way[0] : 0, way[1]]]), 'flipped left to right with the text');
  } finally { await closeAll(() => page && closeChrome(page), close); }
});

test('teleprompter widget: a timed pause sits on the line, counts down and goes on; the button holds it', { timeout: 60000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { base, close } = ctx;
  let page = null;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  const control = (action, arg) => call('POST', '/api/teleprompter/control', { action, arg });
  try {
    await call('PUT', '/api/teleprompter/settings', { wpm: 300, countdownSec: 0 });
    await call('POST', '/api/teleprompter/scripts', { title: 'Pausas', blocks: [
      { title: 'A', text: 'uno dos tres [GESTO: abre las manos] cuatro cinco [CALLA 1,5 s: suena el timbre] seis siete' },
      { title: 'B', text: '[CALLA 30 s: espera la música]\nocho nueve diez' },
    ] });
    page = await openChromePage(ctx.bin, 'about:blank');
    const c = page.cdp;
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: `${base}/widget/teleprompter` });
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 10`, { timeoutMs: 15000 });
    const pause = i => dom(c, `(() => { const el = document.querySelector('.cue[data-pause="${i}"]');
      return { kind: el.dataset.kind, label: el.querySelector('.cue-k').textContent, left: el.querySelector('.cue-n').textContent, text: el.querySelector('.cue-t').textContent,
        on: el.classList.contains('on'), held: el.classList.contains('held'),
        start: document.getElementById('count').classList.contains('on') }; })()`);
    const onLine = i => waitChromeDom(c, `(() => { const r = document.querySelector('.cue[data-pause="${i}"]').getBoundingClientRect(); return Math.abs((r.top + r.bottom) / 2 - innerHeight * .46) <= 2; })()`, { timeoutMs: 3000 });
    const idle = await pause(0);
    assert.deepEqual([idle.kind, idle.label, idle.left, idle.text, idle.on, idle.start], ['calla', 'CALLA', '1,5 s', 'suena el timbre', false, false]);

    // nothing in the middle of the text covers the word after it, and the gesture does not stop the text
    const covered = `[...document.querySelectorAll('.cue')].filter(cue => { const a = cue.getBoundingClientRect();
      return [...document.querySelectorAll('.w')].some(w => { const b = w.getBoundingClientRect(); return a.left < b.right && b.left < a.right && a.top + 1 < b.bottom && b.top + 1 < a.bottom; }); }).length`;
    assert.equal(await dom(c, covered), 0);

    await control('play');
    await waitChromeDom(c, `document.querySelector('.cue[data-pause="0"]').classList.contains('on')`, { timeoutMs: 5000 });
    await onLine(0);   // the note slides onto the reading line
    const first = await pause(0);
    assert.match(first.left, /^[01],\d s$/);
    assert.deepEqual([first.held, first.start], [false, false], 'the big start countdown stays off');
    // it goes on by itself and reaches the pause that opens the next block
    await waitChromeDom(c, `document.querySelector('.cue[data-pause="1"]').classList.contains('on')`, { timeoutMs: 5000 });
    assert.deepEqual([(await pause(0)).on, (await pause(0)).left], [false, '1,5 s'], 'the finished one shows its length again');
    assert.match((await pause(1)).left, /^(29,\d|30,0) s$/);

    await control('toggle');
    await waitChromeDom(c, `document.querySelector('.cue[data-pause="1"]').classList.contains('held')`);
    const held = await pause(1);
    assert.deepEqual([held.on, held.left], [true, 'en espera']);
    await onLine(1);
    await control('toggle');
    await waitChromeDom(c, `!document.querySelector('.cue.on') && document.querySelector('.w[data-i="7"]').classList.contains('read')`);
    assert.equal((await pause(1)).start, false, 'no start countdown when it goes on');

    // entering the block again while stopped: the pending pause waits on the line
    await control('pause'); await control('block', '1');
    await waitChromeDom(c, `!document.querySelector('.w[data-i="7"]').classList.contains('read')`);
    await onLine(1);

    // leaving a running pause for an empty script
    await control('play');
    await waitChromeDom(c, `!!document.querySelector('.cue.on')`);
    await dom(c, `window.__errors = [], addEventListener('error', e => window.__errors.push(e.message)), true`);
    await call('POST', '/api/teleprompter/scripts', { title: 'Vacío', blocks: [{ title: 'A', text: '' }] });
    await waitChromeDom(c, `!!document.querySelector('.empty')`);
    await dom(c, `new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
    assert.deepEqual(await dom(c, `window.__errors`), []);
  } finally { await closeAll(() => page && closeChrome(page), close); }
});

test('teleprompter widget: with several notes opening a block, the first sentence is in sight while it waits on a phone', { timeout: 60000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { base, close } = ctx;
  let page = null;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  try {
    await call('PUT', '/api/teleprompter/settings', { wpm: 300, size: 38, countdownSec: 0 });
    await call('POST', '/api/teleprompter/scripts', { title: 'Avisos', blocks: [
      { title: 'El pan', text: 'Sale el pan.\n\n[MIRA: izquierda, el horno]\n[CALLA 1,2 s: «¡Ding!»]' },
      { title: 'La masa', text: '[VOZ: despacio, con calma]\n[MIRA: izquierda, la mesa, hasta «lista»]\n[CALLA 2,1 s: suena la radio]\n\n¿Ya está? Casi, falta [GESTO: junta las manos] amasar un poco.' },
    ] });
    page = await openChromePage(ctx.bin, 'about:blank');
    const c = page.cdp;
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: `${base}/widget/teleprompter` });
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 10`, { timeoutMs: 15000 });
    const running = i => waitChromeDom(c, `(() => { const el = document.querySelector('.cue[data-pause="${i}"].on'), r = el?.getBoundingClientRect(); return !!r && Math.abs((r.top + r.bottom) / 2 - innerHeight * .46) <= 2; })()`, { timeoutMs: 5000 });
    const block = async () => (await (await fetch(base + '/api/teleprompter')).json()).playback.block;
    await call('POST', '/api/teleprompter/control', { action: 'play' });
    await running(0);
    assert.equal(await block(), 0, 'the closing pause is still the first block');
    assert.equal(await dom(c, `document.querySelector('.cue.on .cue-t').textContent`), '«¡Ding!»');
    await running(1);
    assert.equal(await block(), 1);
    // the bottom fade starts at 72 % of the height
    const sentence = await dom(c, `[3, 4].map(i => document.querySelector('.w[data-i="' + i + '"]').getBoundingClientRect().bottom / innerHeight)`);
    assert.ok(sentence.every(y => y < 0.72), `«¿Ya está?» is above the fade (${sentence})`);
  } finally { await closeAll(() => page && closeChrome(page), close); }
});

test('teleprompter widget: a free slot leaves only the idea on screen until the button', { timeout: 60000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { base, close } = ctx;
  let page = null;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  const control = (action, arg) => call('POST', '/api/teleprompter/control', { action, arg });
  try {
    await call('PUT', '/api/teleprompter/settings', { wpm: 300, size: 44, countdownSec: 0 });
    await call('POST', '/api/teleprompter/scripts', { title: 'Libre', blocks: [{ title: 'A', text: 'uno dos [LIBRE: cuenta cómo regateaste desproporcionadamente la tetera] tres cuatro' }] });
    page = await openChromePage(ctx.bin, 'about:blank');
    const c = page.cdp;
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: `${base}/widget/teleprompter` });
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 4`, { timeoutMs: 15000 });
    assert.deepEqual(await dom(c, `(() => { const el = document.querySelector('.cue'); return [el.dataset.kind, el.querySelector('.cue-k').textContent, el.querySelector('.cue-t').textContent, !!el.querySelector('.cue-n'), document.getElementById('free').classList.contains('on')]; })()`),
      ['libre', 'LIBRE', 'cuenta cómo regateaste desproporcionadamente la tetera', false, false]);
    await control('play');
    await waitChromeDom(c, `document.getElementById('free').classList.contains('on')`, { timeoutMs: 5000 });
    const shown = await dom(c, `(() => { const box = document.getElementById('free'), idea = box.querySelector('.free-t'), r = idea.getBoundingClientRect(), w = document.querySelector('.w').getBoundingClientRect();
      return { idea: idea.textContent, fits: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && idea.scrollWidth <= idea.clientWidth,
        big: parseFloat(getComputedStyle(idea).fontSize) > parseFloat(getComputedStyle(document.getElementById('track')).fontSize) * .9, hidesText: box.contains(document.elementFromPoint(w.left + 2, w.top + 2)),
        time: box.querySelector('.free-n').textContent, count: document.getElementById('count').classList.contains('on') }; })()`);
    assert.deepEqual(shown, { idea: 'cuenta cómo regateaste desproporcionadamente la tetera', fits: true, big: true, hidesText: true, time: '0:00', count: false });
    await waitChromeDom(c, `document.querySelector('.free-n').textContent === '0:01'`, { timeoutMs: 4000 });
    await control('toggle');
    await waitChromeDom(c, `!document.getElementById('free').classList.contains('on') && document.querySelector('.w[data-i="2"]').classList.contains('read')`, { timeoutMs: 4000 });
  } finally { await closeAll(() => page && closeChrome(page), close); }
});

test('teleprompter widget: a gaze or a pause shows where the thing will be on screen, without covering or moving the text', { timeout: 90000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { base, close } = ctx;
  let page = null;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  const control = (action, arg) => call('POST', '/api/teleprompter/control', { action, arg });
  const filler = 'esto es texto de sobra para llenar varias líneas de la pantalla y comprobar que nada lo tapa mientras se lee con calma';
  // note → side of the screen where the plan sits, and its box as the reader sees it (mirrored), in %
  const cases = [
    ['izquierda, la tetera | 72 38 19 61', 'izquierda', [9, 38, 19, 61]], ['derecha, el cartel | 5 10 30 40', 'derecha', [65, 10, 30, 40]],
    ['arriba izquierda, la tetera | 70 0 30 30', 'izquierda', [0, 0, 30, 30]], ['abajo a la derecha, la tetera | 0 70 25 30', 'derecha', [75, 70, 25, 30]],
    ['arriba, la tetera | 60 0 30 20', 'izquierda', [10, 0, 30, 20]], ['a cámara, la tetera | 10 60 20 30', 'derecha', [70, 60, 20, 30]],
  ];
  const ignored = ['izquierda, la tetera | 5 38 19 61', 'derecha, la tetera | 72 38 19 61', 'izquierda, la tetera | 72 38 19', 'izquierda, la tetera'];
  const plans = `[...document.querySelectorAll('.plan')].filter(el => getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden').map(el => { const r = el.getBoundingClientRect(), s = el.querySelector('.plan-s').getBoundingClientRect(), b = el.querySelector('.plan-b').getBoundingClientRect(), y = el.querySelector('.plan-y').getBoundingClientRect();
    const pc = (v, t) => Math.round(v / t * 100), cx = (r.left + r.right) / 2 / innerWidth;
    return { side: cx < .5 ? 'izquierda' : 'derecha', box: [pc(b.left - s.left, s.width), pc(b.top - s.top, s.height), pc(b.width, s.width), pc(b.height, s.height)], now: el.classList.contains('now'), text: el.querySelector('.plan-t').textContent,
      ratio: Math.abs(s.width / s.height - 16 / 9) < .03, me: Math.abs((y.left + y.right) / 2 - (s.left + s.right) / 2) < 2 && y.height > s.height * .5, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, width: Math.round(r.width),
      covers: [...document.querySelectorAll('.w:not(.read)')].filter(w => { const q = w.getBoundingClientRect(); return r.left < q.right && q.left < r.right && r.top < q.bottom && q.top < r.bottom; }).length }; })`;
  const words = `[...document.querySelectorAll('.w,.cue')].map(w => [w.offsetLeft, w.offsetTop, w.offsetWidth, w.offsetHeight])`;
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1.5);
  try {
    await call('PUT', '/api/teleprompter/settings', { wpm: 60, size: 38, countdownSec: 0 });
    const blocks = boxes => [...cases.map(([note]) => note), ...ignored].map((note, i) => ({ title: 'B' + i, text: `[VOZ: con calma]\n[MIRA: ${boxes ? note : note.replace(/ \|.*/, '')}]\n${filler}` }));
    page = await openChromePage(ctx.bin, 'about:blank');
    const c = page.cdp;
    for (const [width, height, size] of [[1280, 720, 38], [1920, 1080, 38], [390, 844, 38], [844, 390, 38], [800, 600, 72]]) {
      const where = `${width}x${height}, size ${size}`;
      await call('PUT', '/api/teleprompter/settings', { size });
      await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await call('POST', '/api/teleprompter/scripts', { title: 'Sin', blocks: blocks(false) });
      await c.send('Page.navigate', { url: `${base}/widget/teleprompter?v=${width}` });
      await waitChromeDom(c, `document.querySelectorAll('.w').length > 100`, { timeoutMs: 15000 });
      const before = await dom(c, words);
      assert.deepEqual(await dom(c, plans), [], `${where}: nothing without numbers`);
      await call('POST', '/api/teleprompter/scripts', { title: 'Con', blocks: blocks(true) });
      await waitChromeDom(c, `document.querySelectorAll('.plan').length === ${cases.length}`, { timeoutMs: 15000 });
      assert.deepEqual(await dom(c, words), before, `${where}: nothing moves`);
      assert.equal(await dom(c, `[...document.querySelectorAll('.cue')].some(el => el.textContent.includes('|'))`), false, 'the numbers are not shown in the note');
      for (const [i, [note, side, box]] of cases.entries()) {
        await control('block', String(i));
        await waitChromeDom(c, `(() => { const p = ${plans}, w = document.querySelectorAll('.blk')[${i}].querySelector('.w').getBoundingClientRect(); return p.length === 1 && p[0].now && Math.abs((w.top + w.bottom) / 2 / innerHeight - .46) < .01; })()`, { timeoutMs: 6000 });
        const [{ box: seen, width: w, ...plan }] = await dom(c, plans);
        assert.deepEqual(plan, { side, now: true, text: note.replace(/ \|.*/, '').split(', ')[1], ratio: true, me: true, inside: true, covers: 0 }, `${where}, ${note}`);
        assert.ok(near(seen, box), `${where}, ${note}: box at ${seen}`);
        if (width >= 1280) assert.ok(w >= 190, `${where}: big enough to read at a glance (${w} px)`);
      }
      for (const [k, note] of ignored.entries()) {
        await control('block', String(cases.length + k));
        await waitChromeDom(c, `${plans}.length === 0`, { timeoutMs: 6000 });
        assert.equal(await dom(c, `!!document.querySelectorAll('.blk')[${cases.length + k}].querySelector('.cue-dir')`), true, `${note}: the arrow stays`);
      }
    }
    // «Espejo»: everything flips together, so the glass gives it back the right way round
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await call('PUT', '/api/teleprompter/settings', { mirror: true, size: 38 });
    await control('block', '0');
    await waitChromeDom(c, `${plans}[0]?.side === 'derecha'`, { timeoutMs: 6000 });
    assert.ok(near((await dom(c, plans))[0].box, [72, 38, 19, 61]));
    await call('PUT', '/api/teleprompter/settings', { mirror: false });

    // timing: announced a moment before, full on its word, gone with the next gaze; a pause shows its own while it lasts
    await call('POST', '/api/teleprompter/scripts', { title: 'Tiempos', blocks: [{ title: 'A', text: 'uno dos tres cuatro [MIRA: izquierda, la tetera | 72 38 19 61] cinco seis [CALLA 2 s: suena la radio | 5 40 20 50] siete [MIRA: a cámara] ocho nueve' }] });
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 9 && ${plans}.length === 0`);
    await control('play');
    await waitChromeDom(c, `${plans}.length === 1 && !${plans}[0].now`, { timeoutMs: 6000 });
    const { playback } = await (await fetch(base + '/api/teleprompter')).json();
    assert.ok(4 - playback.position > 0.9 && 4 - playback.position < 1.6, `about 1.5 s early (${4 - playback.position})`);
    await waitChromeDom(c, `${plans}.some(p => p.now && p.text === 'la tetera')`, { timeoutMs: 4000 });
    await waitChromeDom(c, `!!document.querySelector('.cue.on') && ${plans}.length === 1 && ${plans}[0].now && ${plans}[0].text === 'suena la radio' && ${plans}[0].side === 'derecha'`, { timeoutMs: 5000 });
    await waitChromeDom(c, `!document.querySelector('.cue.on') && ${plans}.length === 1 && ${plans}[0].text === 'la tetera'`, { timeoutMs: 5000 });
    await waitChromeDom(c, `${plans}.length === 0`, { timeoutMs: 4000 });

    // two on the same word: the one announced is the one that stays, never the other side
    await call('POST', '/api/teleprompter/scripts', { title: 'Juntas', blocks: [{ title: 'A', text: 'uno [MIRA: izquierda, la tetera | 75 5 20 20][GESTO: palma | 5 5 20 20] dos tres [MIRA: izquierda, la cinta | 75 5 20 20] [CALLA 2 s: suena la radio | 5 5 20 20] cuatro' }] });
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 4`);
    await c.send('Runtime.evaluate', { expression: `window.seen = []; (function look() { for (const p of ${plans}) { const k = (p.now ? 'now ' : 'soon ') + p.text; if (seen.at(-1) !== k) seen.push(k); } window.looking = requestAnimationFrame(look); })()` });
    await control('play');
    await waitChromeDom(c, `seen.includes('now la cinta')`, { timeoutMs: 9000 });
    await c.send('Runtime.evaluate', { expression: 'cancelAnimationFrame(looking)' });
    assert.deepEqual(await dom(c, 'seen'), ['soon palma', 'now palma', 'now suena la radio', 'now la cinta']);

    // up and down count as well: a box that contradicts the arrow leaves only the arrow; words after a bar are still read
    for (const [note, text] of [['arriba, el cartel | 5 80 20 20', 'arriba, el cartel'], ['abajo izquierda, el cartel | 70 0 20 20', 'abajo izquierda, el cartel'], ['izquierda | reloj', 'izquierda | reloj']]) {
      await call('POST', '/api/teleprompter/scripts', { title: note, blocks: [{ title: note, text: `[MIRA: ${note}] uno` }] });
      await waitChromeDom(c, `document.querySelector('.cue-t')?.textContent === ${JSON.stringify(text)}`);
      assert.equal(await dom(c, `document.querySelectorAll('.plan').length`), 0, note);
    }

    // on a short window the row climbs while it is read: the plan steps aside rather than cover an unread word
    for (const [width, height] of [[640, 360], [844, 390]]) {
      await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await call('POST', '/api/teleprompter/scripts', { title: 'Baja ' + width, blocks: [{ title: 'A', text: '[MIRA: izquierda, la tetera | 75 5 20 20] uno [VOZ: con calma] [GESTO: saluda] dos' }] });
      await waitChromeDom(c, `document.querySelectorAll('.w').length === 2 && ${plans}.length === 1`);
      await c.send('Runtime.evaluate', { expression: `window.covered = 0; window.shown = 0; (function look() { const p = ${plans}; covered += p.reduce((n, x) => n + x.covers, 0); shown += p.length; window.looking = requestAnimationFrame(look); })()` });
      await control('play');
      await waitChromeDom(c, `document.querySelectorAll('.w.read').length === 2`, { timeoutMs: 6000 });
      await c.send('Runtime.evaluate', { expression: 'cancelAnimationFrame(looking)' });
      assert.equal(await dom(c, 'covered'), 0, `${width}x${height}`);
      assert.ok(await dom(c, 'shown') > 20, `${width}x${height}: still shown the rest of the time`);
    }
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

    // real shapes: two thirds of the screen (the speaker moves to the free third), a narrow one at the top, one down to the edge; one after another in a block
    const shape = `(() => { const el = document.querySelector('.plan.now'), s = el.querySelector('.plan-s').getBoundingClientRect(), pc = (v, t) => Math.round(v / t * 100), at = q => { const r = el.querySelector(q)?.getBoundingClientRect(); return r?.width ? [pc(r.left - s.left, s.width), pc(r.top - s.top, s.height), pc(r.width, s.width), pc(r.height, s.height)] : null; };
      return { text: el.querySelector('.plan-t').textContent, box: at('.plan-b'), me: at('.plan-y') }; })()`;
    await call('POST', '/api/teleprompter/scripts', { title: 'Formas', blocks: [{ title: 'A', text: '[MIRA: izquierda, la lámina | 33 0 67 100] uno [MIRA: izquierda, la cinta | 55 0 45 22] dos [MIRA: izquierda, la tetera | 72 37 23 63] tres [MIRA: a cámara, todo | 0 0 100 100] cuatro [MIRA: arriba, la banda | 0 0 100 15] cinco [VOZ: con calma | 1 2 3 4] seis [LIBRE: la feria | 72 37 23 63]' }] });
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 6`);
    for (const [word, text, box] of [[0, 'la lámina', [0, 0, 67, 100]], [1, 'la cinta', [0, 0, 45, 22]], [2, 'la tetera', [5, 37, 23, 63]], [3, 'todo', [0, 0, 100, 100]], [4, 'la banda', [0, 0, 100, 15]]]) {
      await control('seek', word);
      await waitChromeDom(c, `document.querySelector('.plan.now .plan-t')?.textContent === ${JSON.stringify(text)}`, { timeoutMs: 3000 });
      const drawn = await dom(c, shape);
      assert.ok(near(drawn.box, box), `${text}: ${drawn.box}`);
      if (text === 'todo') assert.equal(drawn.me, null, 'no room for the speaker');
      else if (text === 'la lámina') assert.ok(drawn.me[0] >= 66 && drawn.me[0] + drawn.me[2] <= 101 && drawn.me[1] + drawn.me[3] >= 99, `in the free third: ${drawn.me}`);
      else if (text === 'la banda') assert.ok(drawn.me && drawn.me[1] >= 15 && Math.abs(drawn.me[0] + drawn.me[2] / 2 - 50) <= 1, `under the band: ${drawn.me}`);
      else assert.ok(Math.abs(drawn.me[0] + drawn.me[2] / 2 - 50) <= 1, `in the middle: ${drawn.me}`);
    }
    assert.equal(await dom(c, `/[0-9|]/.test(document.getElementById('track').textContent + document.getElementById('plans').textContent)`), false, 'the numbers are never written');

    // a gesture with numbers points at its place too; one without them leaves the plan as it was
    await call('POST', '/api/teleprompter/scripts', { title: 'Gestos', blocks: [{ title: 'A', text: 'uno [MIRA: izquierda, la tetera | 72 38 19 61] dos [GESTO: sonríe] tres [GESTO: palma | 5 40 20 50] cuatro cinco' }, { title: 'B', text: 'seis siete' }] });
    await waitChromeDom(c, `document.querySelectorAll('.w').length === 7`);
    assert.deepEqual(await dom(c, `[...document.querySelectorAll('.cue-t')].map(el => el.textContent)`), ['izquierda, la tetera', 'sonríe', 'palma']);
    const seen = `${plans}.filter(p => p.now).map(p => p.side + ' ' + p.text).join()`;
    for (const [word, expected] of [[1, 'izquierda la tetera'], [2, 'izquierda la tetera'], [3, 'derecha palma'], [4, 'derecha palma'], [5, '']]) {
      await control('seek', word);
      await waitChromeDom(c, `${seen} === ${JSON.stringify(expected)}`, { timeoutMs: 3000 });
    }

    // during the start countdown the first one is only announced
    await call('PUT', '/api/teleprompter/settings', { countdownSec: 3 });
    await control('reset');
    await call('POST', '/api/teleprompter/scripts', { title: 'Inicio', blocks: [{ title: 'A', text: '[MIRA: izquierda, la tetera | 72 38 19 61] uno dos tres' }] });
    await control('play');
    await waitChromeDom(c, `document.getElementById('count').classList.contains('on') && ${plans}.length === 1 && !${plans}[0].now`, { timeoutMs: 2000 });
    await waitChromeDom(c, `${plans}[0]?.now`, { timeoutMs: 5000 });
  } finally { await closeAll(() => page && closeChrome(page), close); }
});
