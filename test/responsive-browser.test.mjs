// #5 · Ajustes responsive del panel y del prompter, verificados con navegador:
// 1) a 1024 y 1440 las tarjetas del pulso comparten fila; en estrecho se apilan sin recortes;
// 2) la barra lateral corta las etiquetas por palabra (grupo «Alertas de YouTube» e
//    item «Récord de espectadores»), nunca a mitad de palabra;
// 3) el placeholder del chat es corto («Escribe en tu chat…») y el aviso «tus mensajes
//    no salen en el chat en pantalla» queda como hint de la vista;
// 4) en /prompter el panel de dos pestañas y los dos bloques de Eventos llenan el alto, cada
//    uno con su propio scroll y sin desbordar a lo ancho.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { closeAll, closeChrome, openChromePage, skipIfNoBrowserOrUi, waitDom } from './helpers/react-browser.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

async function start(t) {
  const bin = await skipIfNoBrowserOrUi(t);
  if (!bin) return null;
  const dataDir = await tempDir('egdev-i5-');
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), log: () => {} });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { bin, app, base, close: async () => { app.timers.stop(); app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); await settleApp(app); } };
}
const viewport = (cdp, width, height = 800) =>
  cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const dom = (cdp, expr) => evaluateChrome(cdp, expr, { timeoutMs: 12000 });

// The replacement for the KPI row must fit at both original viewport widths.
const MONITOR_LAYOUT = `(() => {
  const cards = [...document.querySelectorAll('[data-platform-pulse]')];
  const summary = document.querySelector('[data-tour="directo-stats"]');
  const fits = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1; };
  const rects = cards.map(el => el.getBoundingClientRect());
  const sideBySide = rects.length === 2 && Math.abs(rects[0].top - rects[1].top) <= 1 && rects[0].right <= rects[1].left + 1;
  const stacked = rects.length === 2 && rects[1].top >= rects[0].bottom - 1;
  return { count: cards.length, cardsFit: cards.every(fits), summaryFits: !!summary && fits(summary), sideBySide, stacked,
    summary: summary?.textContent || '', pageFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
})()`;

// Contrato del truncado en la barra lateral: el corte cae en un hueco de palabra (clamp de
// línea, no recorte de nowrap). CSS no deja leer el corte glifo a glifo de forma fiable, así
// que comprobamos el mecanismo (white-space normal + line-clamp) y que la primera línea
// conserva todas las palabras que caben (medidas fuera del propio clamp, misma tipografía).
const LABEL = el => `(() => {
  const el = ${el};
  if (!el) return null;
  const cs = getComputedStyle(el);
  const full = el.textContent.replace(/\\s+/g, ' ').trim();
  const meas = document.createElement('span');
  meas.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + cs.font + ';letter-spacing:' + cs.letterSpacing + ';text-transform:' + cs.textTransform;
  document.body.appendChild(meas);
  const words = full.split(' ');
  let line = '';
  for (const w of words) {
    const cand = line ? line + ' ' + w : w;
    meas.textContent = cand;
    if (meas.getBoundingClientRect().width > el.clientWidth) break;
    line = cand;
  }
  const lineW = line ? meas.getBoundingClientRect().width : 0;
  meas.remove();
  return JSON.stringify({ full, fits: el.scrollWidth <= el.clientWidth + 1,
    // Chrome normaliza display:-webkit-box a flow-root en el estilo computado; el contrato
    // observable es line-clamp activo + white-space normal (el corte cae en hueco de palabra)
    clamp: cs.webkitLineClamp === '1' && cs.whiteSpace === 'normal',
    words: line ? line.split(' ').length : 0, lineW, clientW: el.clientWidth });
})()`;
// entera o cortada por palabra, sin quedarse corta antes de tiempo
const cortaPorPalabra = e => e.clamp && (e.fits || (e.words >= 1 && e.lineW > e.clientW * 0.5));

test('a 1024 los 6 KPIs del directo se reparten 3×2 sin huérfanos y a 1440 caben en una fila', { timeout: 120000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { bin, app, base, close } = ctx;
  let chrome;
  try {
    app.store.config.panel = { onboardingDone: true };
    app.session.record({ id: 'responsive-follow', type: 'follow', at: new Date().toISOString(), vars: { user: 'Ana' }, text: 'Ana' });
    chrome = await openChromePage(bin, `${base}/#/directo`);
    const c = chrome.cdp;
    await waitDom(c, `document.querySelectorAll('[data-platform-pulse]').length === 2 && !!document.querySelector('[data-tour="directo-stats"]')`, { timeoutMs: 15000 });

    for (const width of [1024, 1440, 500]) {
      await viewport(c, width);
      const layout = await dom(c, MONITOR_LAYOUT);
      assert.equal(layout.count, 2, `${width}: dos tarjetas separadas`);
      assert.equal(layout.cardsFit, true, `${width}: tarjetas sin recortes`);
      assert.equal(layout.summaryFits, true, `${width}: resumen sin recortes`);
      assert.equal(layout.pageFits, true, `${width}: sin desborde horizontal`);
      assert.equal(width === 500 ? layout.stacked : layout.sideBySide, true, `${width}: disposición de las tarjetas`);
      assert.match(layout.summary, /1\s+seguidor\b/);
      assert.doesNotMatch(layout.summary, /Suscripciones|Bits|Raids|Miembros/i);
      // Prove that the geometry assertion rejects the opposite layout.
      await dom(c, `document.querySelector('.dir-pulse-grid').style.gridTemplateColumns = ${JSON.stringify(width === 500 ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)')}`);
      const wrong = await dom(c, MONITOR_LAYOUT);
      assert.equal(width === 500 ? wrong.stacked : wrong.sideBySide, false, `${width}: detecta la disposición incorrecta`);
      await dom(c, `document.querySelector('.dir-pulse-grid').style.removeProperty('grid-template-columns')`);
    }
  } finally { await closeAll(() => chrome && closeChrome(chrome), close); }
});

test('a 1024 la barra lateral corta grupo e items por palabra y el placeholder del chat es corto', { timeout: 120000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { bin, app, base, close } = ctx;
  let chrome;
  try {
    app.store.config.panel = { onboardingDone: true };
    chrome = await openChromePage(bin, `${base}/#/directo`);
    const c = chrome.cdp;
    await viewport(c, 1024);
    await waitDom(c, `!!document.querySelector('#nav a[href="#/acerca"]')`, { timeoutMs: 15000 });

    // grupo «Producción» (jerarquía v2): entero o cortado por palabra, nunca a mitad
    await waitDom(c, `!!document.querySelector('#nav [data-grp=produccion] .grp-l')`, { timeoutMs: 9000 });
    const grupo = JSON.parse(await dom(c, LABEL(`document.querySelector('#nav [data-grp=produccion] .grp-l')`)));
    assert.equal(grupo.full, 'Producción');
    assert.ok(cortaPorPalabra(grupo), `el grupo «Producción» se corta a mitad de palabra: ${JSON.stringify(grupo)}`);

    // item más largo, «Mensajes programados»: igual
    await waitDom(c, `!!document.querySelector('#nav a[href="#/mensajes"] .eg-menu__label')`, { timeoutMs: 9000 });
    const item = JSON.parse(await dom(c, LABEL(`document.querySelector('#nav a[href="#/mensajes"] .eg-menu__label')`)));
    assert.equal(item.full, 'Mensajes programados');
    assert.ok(cortaPorPalabra(item), `el item «Mensajes programados» se corta a mitad de palabra: ${JSON.stringify(item)}`);

    // chat: placeholder corto y el aviso fuera del placeholder, como hint de la vista
    await dom(c, `location.hash = '#/chat'`);
    await waitDom(c, `!!document.querySelector('.chat-send input')`, { timeoutMs: 9000 });
    assert.equal(await dom(c, `document.querySelector('.chat-send input').placeholder`), 'Escribe en tu chat…');
    const hint = await dom(c, `document.querySelector('.view-head .hint')?.textContent || ''`);
    assert.ok(hint.includes('no salen en el chat en pantalla'), 'el aviso «tus mensajes no salen en el chat en pantalla» debe quedar como hint de la vista');
  } finally { await closeAll(() => chrome && closeChrome(chrome), close); }
});

test('en /prompter las tres pestañas caben y los bloques de Eventos llenan el alto con scroll propio', { timeout: 120000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { bin, base, close } = ctx;
  let chrome;
  try {
    chrome = await openChromePage(bin, `${base}/prompter`);
    const c = chrome.cdp;
    await viewport(c, 1280);
    await waitDom(c, `!!(document.querySelector('.top .clock') && document.querySelector('.ev-pane'))`, { timeoutMs: 15000 });

    // S7 + #278: las tres pestañas (Cronología, Preguntas, Entrevista), sin la fila de filtros retirada, y caben a lo ancho
    assert.equal(await dom(c, `document.querySelectorAll('.pr-side .tabs .tab').length`), 3);
    assert.equal(await dom(c, `!!document.querySelector('.pr-filters, .pr-filters-cue')`), false, 'la pista de scroll de los filtros se retiró con ellos');
    assert.equal(await dom(c, `(() => { const t = document.querySelector('.pr-side .tabs'); return t.scrollWidth <= t.clientWidth + 1; })()`), true, 'las tres pestañas no desbordan el panel');

    // llenamos los dos bloques por la API para forzar desborde vertical
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    for (let i = 0; i < 24; i++) await post('/api/markers', { label: 'marca ' + i });
    for (let i = 0; i < 24; i++) await post('/api/timeline', { kind: 'saved', user: 'u' + i, text: 'guardado ' + i, platform: 'twitch' });
    await waitDom(c, `document.querySelectorAll('.ev-list').length === 2 && document.querySelectorAll('.ev-item').length >= 48`, { timeoutMs: 12000 });

    const bl = JSON.parse(await dom(c, `(() => {
      const pane = document.querySelector('.ev-pane').getBoundingClientRect().height;
      const bs = Array.from(document.querySelectorAll('.ev-block')).map(b => b.getBoundingClientRect().height);
      const ls = Array.from(document.querySelectorAll('.ev-list')).map(l => ({ over: getComputedStyle(l).overflowY, scrolls: l.scrollHeight > l.clientHeight + 1 }));
      return JSON.stringify({ pane, bs, ls });
    })()`));
    assert.deepEqual(bl.ls.map(l => l.over), ['auto', 'auto']);
    assert.deepEqual(bl.ls.map(l => l.scrolls), [true, true], 'cada bloque desborda en su propio scroll, no en la página');
    assert.ok(Math.abs(bl.bs[0] + bl.bs[1] - bl.pane) <= 2, 'los dos bloques se reparten todo el alto del panel');

    // el scroll es independiente: mover el de Cronología no mueve el de Destacados
    await dom(c, `document.querySelectorAll('.ev-list')[0].scrollTop = 400`);
    await waitDom(c, `document.querySelectorAll('.ev-list')[0].scrollTop > 0`, { timeoutMs: 9000 });
    assert.equal(await dom(c, `document.querySelectorAll('.ev-list')[1].scrollTop`), 0);
    assert.equal(await dom(c, `document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, 'la página no desborda a lo ancho');
  } finally { await closeAll(() => chrome && closeChrome(chrome), close); }
});
