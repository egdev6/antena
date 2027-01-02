// Teleprompter (#143): prueba de navegador del widget — regresión del render por párrafos.
// Un bloque con dos párrafos separados por una línea en blanco y una [nota] debe renderizar
// todas sus palabras, sin errores de página y con un <p> por párrafo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

test('teleprompter widget: a gaze note shows its picture on its side, without covering or moving the text', { timeout: 90000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { app, base, close } = ctx;
  let page = null;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: JSON.stringify(body) });
    assert.equal(r.ok, true, `${method} ${p} -> ${r.status}`);
    return r.json();
  };
  const control = (action, arg) => call('POST', '/api/teleprompter/control', { action, arg });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const sides = ['izquierda', 'derecha', 'arriba', 'abajo', 'arriba izquierda', 'arriba derecha', 'abajo izquierda', 'abajo derecha'];
  const filler = 'esto es texto de sobra para llenar varias líneas de la pantalla y comprobar que nada lo tapa mientras se lee con calma';
  try {
    await mkdir(app.mediaDir, { recursive: true });
    await writeFile(path.join(app.mediaDir, 'tetera roja.png'), png);
    await call('PUT', '/api/teleprompter/settings', { wpm: 60, size: 38, countdownSec: 0, lookSec: 1.5 });
    const blocks = images => [
      ...sides.map(side => ({ title: side, text: `[MIRA: ${side}, la tetera${images ? ' | tetera roja.png' : ''}] ${filler}` })),
      { title: 'Falta', text: `[MIRA: izquierda, el tren${images ? ' | no-existe.png' : ''}] ${filler}` },
      { title: 'Tiempos', text: `uno dos tres cuatro [MIRA: derecha, la tetera${images ? ' | tetera roja.png' : ''}] cinco seis [MIRA: a cámara] siete [MIRA: arriba, fin${images ? ' | tetera roja.png' : ''}] ocho [CALLA 1 s]` },
    ];
    await call('POST', '/api/teleprompter/scripts', { title: 'Sin imágenes', blocks: blocks(false) });
    page = await openChromePage(ctx.bin, 'about:blank');
    const c = page.cdp;
    const words = `[...document.querySelectorAll('.w')].map(w => [w.offsetLeft, w.offsetTop, w.offsetWidth])`;
    const looks = `[...document.querySelectorAll('.look')].filter(el => getComputedStyle(el).display !== 'none').map(el => { const r = el.getBoundingClientRect(), img = el.querySelector('img');
      const cx = (r.left + r.right) / 2 / innerWidth, cy = (r.top + r.bottom) / 2 / innerHeight;
      return { x: cx < .34 ? 'izquierda' : cx > .66 ? 'derecha' : 'centro', y: cy < .34 ? 'arriba' : cy > .66 ? 'abajo' : 'medio', now: el.classList.contains('now'), missing: el.classList.contains('missing'),
        arrow: !!el.querySelector('.cue-dir'), text: el.querySelector('.look-t').textContent, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, shown: !el.classList.contains('missing') && img.naturalWidth > 0,
        covers: [...document.querySelectorAll('.w:not(.read)')].filter(w => { const b = w.getBoundingClientRect(); return b.top < innerHeight * .72 && r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom; }).length }; })`;
    for (const [width, height] of [[1280, 720], [1920, 1080], [390, 844]]) {
      const upright = height > width, where = `${width}x${height}`;
      await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await call('POST', '/api/teleprompter/scripts', { title: 'Sin imágenes', blocks: blocks(false) });
      await c.send('Page.navigate', { url: `${base}/widget/teleprompter?plain=${width}` });
      await waitChromeDom(c, `document.querySelectorAll('.w').length > 100`, { timeoutMs: 15000 });
      const before = await dom(c, words);
      assert.deepEqual(await dom(c, looks), [], `${where}: nothing without a picture`);
      await call('POST', '/api/teleprompter/scripts', { title: 'Con imágenes', blocks: blocks(true) });
      await waitChromeDom(c, `document.querySelectorAll('.look').length === 11`, { timeoutMs: 15000 });
      assert.deepEqual(await dom(c, words), before, `${where}: not a single word moves`);
      for (const [i, side] of sides.entries()) {
        await control('block', String(i));
        await waitChromeDom(c, `(() => { const on = ${looks}; return on.length === 1 && on[0].now && on[0].shown && document.querySelectorAll('.blk')[${i}].querySelector('.look, .cue') && Math.abs(document.querySelectorAll('.blk')[${i}].querySelector('.w').getBoundingClientRect().top / innerHeight - .46) < .1; })()`, { timeoutMs: 6000 });
        const [look] = await dom(c, looks);
        const expected = { x: /izquierda|derecha/.exec(side)?.[0] ?? 'centro', y: upright ? 'arriba' : /arriba|abajo/.exec(side)?.[0] ?? 'medio', now: true, missing: false, arrow: true, text: 'la tetera', inside: true, shown: true, covers: 0 };
        assert.deepEqual(look, expected, `${where}, ${side}`);
      }
      await control('block', '8');
      await waitChromeDom(c, `${looks}.some(x => x.missing)`, { timeoutMs: 6000 });
      const [missing] = await dom(c, looks);
      assert.deepEqual([missing.missing, missing.arrow, missing.text, missing.covers], [true, true, 'no-existe.png', 0], `${where}: a missing file leaves its name and the arrow`);
    }
    // mirrored: the picture changes side together with the text
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await control('block', '0');
    await call('PUT', '/api/teleprompter/settings', { mirror: true });
    await waitChromeDom(c, `${looks}[0]?.x === 'derecha'`, { timeoutMs: 6000 });
    await call('PUT', '/api/teleprompter/settings', { mirror: false });

    // timing: dimmed a moment before its word, full on it, gone with the next gaze; a picture lasts through the pause that closes the block
    await control('block', '9');
    await waitChromeDom(c, `${looks}.length === 0`);
    await control('play');
    await waitChromeDom(c, `${looks}.length === 1 && !${looks}[0].now`, { timeoutMs: 6000 });
    const { playback, script } = await (await fetch(base + '/api/teleprompter')).json();
    const early = script.blocks[9].start + 4 - playback.position;
    assert.ok(early > 0.9 && early < 1.6, `it comes about 1.5 s early (${early})`);
    await waitChromeDom(c, `${looks}[0]?.now`, { timeoutMs: 4000 });
    await waitChromeDom(c, `${looks}.length === 1 && ${looks}[0].y === 'arriba' && !${looks}[0].now`, { timeoutMs: 4000 });
    await waitChromeDom(c, `!!document.querySelector('.cue.on') && ${looks}[0]?.now && ${looks}[0].text === 'fin'`, { timeoutMs: 6000 });
    await waitChromeDom(c, `${looks}.length === 0`, { timeoutMs: 4000 });

    // on an upright phone both would go to the same corner: the coming one waits for its turn
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await call('POST', '/api/teleprompter/scripts', { title: 'Juntas', blocks: [{ title: 'A', text: '[MIRA: izquierda, una | tetera roja.png] uno [MIRA: arriba izquierda, otra | tetera roja.png] dos tres' }] });
    await control('play');
    await dom(c, `window.__both = 0, (function f() { window.__both = Math.max(window.__both, [...document.querySelectorAll('.look')].filter(el => getComputedStyle(el).display !== 'none').length); requestAnimationFrame(f); })(), true`);
    await waitChromeDom(c, `${looks}[0]?.now && ${looks}[0].text === 'otra'`, { timeoutMs: 5000 });
    assert.equal(await dom(c, `window.__both`), 1);

    // before the start countdown ends, the first picture is only announced
    await call('PUT', '/api/teleprompter/settings', { countdownSec: 3 });
    await call('POST', '/api/teleprompter/scripts', { title: 'Inicio', blocks: [{ title: 'A', text: '[MIRA: derecha, la tetera | tetera roja.png] uno dos tres' }] });
    await control('play');
    await waitChromeDom(c, `document.getElementById('count').classList.contains('on') && ${looks}.length === 1 && !${looks}[0].now`, { timeoutMs: 2000 });
    await waitChromeDom(c, `${looks}[0]?.now && !document.getElementById('count').classList.contains('on')`, { timeoutMs: 5000 });

    // largest text on a small window: a word wider than its column pushes the picture up, never the other way round
    await c.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    await call('PUT', '/api/teleprompter/settings', { size: 72 });
    const long = 'borrador-de-ilustracion-de-portada-primavera-version-final.png';
    await call('POST', '/api/teleprompter/scripts', { title: 'Grande', blocks: [{ title: 'A', text: '[MIRA: derecha, la tetera | tetera roja.png] internacionalizaciones uno' }, { title: 'B', text: `[MIRA: izquierda, x | ${long}] uno dos` }] });
    await waitChromeDom(c, `document.querySelector('.w').textContent === 'internacionalizaciones' && ${looks}.length === 1 && ${looks}[0].shown`, { timeoutMs: 5000 });
    assert.equal(await dom(c, `document.querySelector('.w').getBoundingClientRect().right > innerWidth * .9`), true, 'the case is real');
    assert.deepEqual(await dom(c, `${looks}.map(l => [l.x, l.covers, l.inside])`), [['derecha', 0, true]]);
    await control('block', '1');
    await waitChromeDom(c, `${looks}[0]?.missing`, { timeoutMs: 5000 });
    assert.deepEqual(await dom(c, `(() => { const el = document.querySelector('.look.now'); return [el.querySelector('.look-t').textContent, el.scrollHeight <= el.clientHeight + 1, el.scrollWidth <= el.clientWidth + 1]; })()`), [long, true, true], 'the whole name is readable');
  } finally { await closeAll(() => page && closeChrome(page), close); }
});
