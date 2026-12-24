// #128 · pruebas de navegador del overlay goal.html y del bloque Goals del panel:
// dos barras con metas diferentes, progreso real, visibilidad de caja y barra,
// showMetric, crear/editar/ocultar/borrar y add/set. Capturas temporales por ejecución.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { closeAll, closeChrome, openChromePage, waitDom, buttonByText } from './helpers/react-browser.mjs';
import { goalsBrowserUi, seedTwitchTotals } from './helpers/goals-browser-app.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';
import { settleApp } from './helpers/temp-dir.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const SHOTS = await mkdtemp(path.join(process.env.ANTENA_GOAL_SCREENSHOTS_ROOT || tmpdir(), 'egdev-128-shots-'));
process.once('exit', code => {
  if (code === 0) rmSync(SHOTS, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  else console.error(`Screenshots retained at ${SHOTS}`);
});

async function start(t) {
  const ui = await goalsBrowserUi(t);
  if (!ui) return null;
  const dataDir = await mkdtemp(path.join(tmpdir(), 'egdev-128-'));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), appDist: ui.dist, log: () => {} });
  await seedTwitchTotals(app);
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const close = async () => {
    app.timers.stop();
    // The test's after hook removes dataDir; all app writers must be done first.
    await closeAll(() => app.channelTotals.flush(), () => app.closeHttp(), () => settleApp(app));
  };
  return { bin: ui.bin, app, base, close };
}

const dom = (chrome, expr) => evaluateChrome(chrome.cdp, expr, { timeoutMs: 12000 });

// Percentage width is relative to the inside of the track's borders, including in custom themes.
const goalFillGeometry = `track => {
  const t = track.getBoundingClientRect(), f = track.querySelector('.fill').getBoundingClientRect();
  const style = track.ownerDocument.defaultView.getComputedStyle(track);
  const left = t.left + parseFloat(style.borderLeftWidth), right = t.right - parseFloat(style.borderRightWidth);
  return { left, top: f.top, edge: f.right, fillLeft: f.left - left, fillWidth: f.width, trackWidth: right - left,
    visible: Math.max(0, Math.min(f.right, right) - Math.max(f.left, left)) };
}`;
const goalFillPercents = `Array.from(document.querySelectorAll('#bars .bar'), track => {
  const { visible, trackWidth } = (${goalFillGeometry})(track);
  return Math.round(100 * visible / trackWidth);
})`;

async function shot(chrome, name) {
  await mkdir(SHOTS, { recursive: true });
  const { data } = await chrome.cdp.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(SHOTS, name), Buffer.from(data, 'base64'));
}

// La caja sintética: dos barras con metas distintas (10 y 5) y progreso real por eventos.
// Los cambios de config se persisten con store.save('widgets') para que el evento 'change'
// llegue al overlay por SSE (una mutación directa no notifica a los widgets).
const putBox = async (app, patch) => { Object.assign(app.store.config.widgets.goals[0], patch); await app.store.save('widgets'); };

test('overlay goal.html: caja con dos barras, progreso, visibilidad de caja/barra y showMetric', { timeout: 90000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { bin, app, base, close } = ctx;
  let chrome;
  try {
    // Caja sintética de dos barras con metas distintas; progreso real vía eventos del motor.
    app.store.config.widgets.goals = [{
      id: 'mixta', title: 'Objetivo Mixto', visible: true, showMetric: true, css: '',
      bars: [
        { id: 'm-tw', platform: 'twitch', metric: 'follows', target: 10, visible: true },
        { id: 'm-yt', platform: 'youtube', metric: 'superchats', target: 5, visible: true },
      ],
    }];
    for (const ev of [{ type: 'follow', vars: {} }, { type: 'follow', vars: {} }, { type: 'follow', vars: {} }, { type: 'follow', vars: {} },
      { type: 'superchat', vars: { amount: 4 } }]) {
      // real platform path (#132: channel totals move only with real platform events)
      (ev.type === 'superchat' ? app.youtube : app.twitch).emit('event', { externalId: 'sim:' + Math.random(), type: ev.type, vars: { ...ev.vars, user: 'Sintético' } });
    }
    await sleep(50);   // los eventos llegan al widget por SSE

    chrome = await openChromePage(bin, `${base}/widget/goal?id=mixta&debug`);
    await waitDom(chrome.cdp, `document.querySelectorAll('#bars .bar').length === 2`, { timeoutMs: 12000 });
    // progreso real: 4/10 = 40 % y 4/5 = 80 % — metas diferentes, anchos diferentes
    assert2(await dom(chrome, goalFillPercents), [40, 80]);
    // #129: logos legibles y valores reales, no porcentajes ni valores recortados.
    assert2(await dom(chrome, `Array.from(document.querySelectorAll('#bars .pct')).map(e => e.textContent)`), ['4/10', '4/5']);
    assert2(await dom(chrome, `Array.from(document.querySelectorAll('#bars svg')).map(e => e.getAttribute('aria-label'))`), ['Twitch', 'YouTube']);
    assert2(await dom(chrome, `Array.from(document.querySelectorAll('#bars .bar')).every(e => e.getBoundingClientRect().height >= 48)`), true);
    // showMetric: la etiqueta «qué cuenta» aparece en ambas barras
    assert2(await dom(chrome, `document.querySelectorAll('#bars .metric').length`), 2);
    await shot(chrome, 'overlay-dos-barras.png');

    // showMetric=false: sin etiquetas de métrica
    await putBox(app, { showMetric: false });
    await sleep(80);
    await waitDom(chrome.cdp, `document.querySelectorAll('#bars .metric').length === 0`, { timeoutMs: 12000 });

    // barra invisible: solo queda una
    app.store.config.widgets.goals[0].bars[1].visible = false;
    await app.store.save('widgets');
    await waitDom(chrome.cdp, `document.querySelectorAll('#bars .bar').length === 1`, { timeoutMs: 12000 });
    await shot(chrome, 'overlay-barra-oculta.png');

    // F2: la caja oculta (visible:false) esconde TODAS sus barras, no solo filtra b.visible
    await putBox(app, { visible: false });
    await sleep(80);
    await waitDom(chrome.cdp, `document.getElementById('goal').style.display === 'none'`, { timeoutMs: 12000 });
    await shot(chrome, 'overlay-caja-oculta.png');
    // restaurar: al activar la caja vuelven las barras visibles
    await putBox(app, { visible: true });
    await sleep(80);
    await waitDom(chrome.cdp, `document.getElementById('goal').style.display === '' && document.querySelectorAll('#bars .bar').length === 1`, { timeoutMs: 12000 });
    await shot(chrome, 'overlay-caja-restaurada.png');
  } finally { await closeAll(() => chrome && closeChrome(chrome), close); }
});

test('panel: el bloque Goals muestra cajas y barras; crear/editar/ocultar/borrar y add/set funcionan en la UI', { timeout: 120000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { bin, app, base, close } = ctx;
  let chrome;
  try {
    app.store.config.widgets.goals = [{
      id: 'mixta', title: 'Objetivo Mixto', visible: true, showMetric: true, css: '',
      bars: [
        { id: 'm-tw', platform: 'twitch', metric: 'follows', target: 10, visible: true },
        { id: 'm-yt', platform: 'youtube', metric: 'superchats', target: 5, visible: true },
      ],
    }];
    chrome = await openChromePage(bin, `${base}/#/widgets/goal-mixta`);
    try {
      await waitDom(chrome.cdp, `!!document.querySelector('.goal-card')`, { timeoutMs: 12000 });
    } catch (e) {
      const diag = await evaluateChrome(chrome.cdp, `JSON.stringify({ hash: location.hash, texto: document.body.innerText.slice(0, 300) })`, { timeoutMs: 8000 }).catch(err => 'eval-fallo: ' + err.message);
      console.error('[diag panel]', diag);
      throw e;
    }
    // los botones de borrado usan confirm(): en headless sin manejador de diálogos
    // bloquearía el evaluador CDP — se sustituye por una versión que acepta siempre.
    await dom(chrome, `window.confirm = () => true; 'ok'`);
    // dos fieldsets (una por barra) y el valor «Ahora» por barra
    assert2(await dom(chrome, `document.querySelectorAll('.goal-card fieldset').length`), 2);
    await shot(chrome, 'panel-caja-dos-barras.png');
    // #129: labels de edición y CSS plegable mantienen contenido editable.
    assert2(await dom(chrome, `!!document.querySelector('.goal-css textarea') && !document.querySelector('.goal-css').open`), true);
    assert2(await dom(chrome, `!!document.querySelector('input[aria-label^="Fijar valor"]')`), true);
    await dom(chrome, `document.querySelector('.goal-css summary').click()`);
    assert2(await dom(chrome, `document.querySelector('.goal-css').open`), true);

    // add/set de barra desde la UI (botones +1 y Fijar de la primera barra)
    await dom(chrome, `${buttonByText('+1')}.click()`);
    await eventually(() => app.session.goalValue('follows', 'twitch'), 1);

    // ocultar la caja con su checkbox «Visible» y comprobar que persiste
    await dom(chrome, `(() => { const c = document.querySelector('.goal-card .row2 input[type=checkbox]'); if (!c) throw new Error('sin checkbox'); c.click(); return 'ok'; })()`);
    await eventually(() => app.store.config.widgets.goals[0].visible, false);

    // añadir y borrar barra desde la UI
    await dom(chrome, `(() => { const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent.trim().startsWith('+ Añadir barra')); if (!b) throw new Error('sin botón de añadir'); b.click(); return 'ok'; })()`);
    await waitDom(chrome.cdp, `document.querySelectorAll('.goal-card fieldset').length === 3`, { timeoutMs: 12000 });
    await dom(chrome, `(() => { const b = Array.from(document.querySelectorAll('.goal-card fieldset button')).find(x => x.textContent.includes('Borrar barra')); if (!b) throw new Error('sin botón de borrar barra'); b.click(); return 'ok'; })()`);
    await waitDom(chrome.cdp, `document.querySelectorAll('.goal-card fieldset').length === 2`, { timeoutMs: 12000 });
    await shot(chrome, 'panel-tras-anadir-borrar.png');

    // editar título desde la UI (LazyInput comita con debounce de 450 ms tras onChange)
    await dom(chrome, `(() => { const i = document.querySelector('.goal-card input'); const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; set.call(i, 'Mixto Editado'); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    for (let i = 0; i < 30 && app.store.config.widgets.goals[0].title !== 'Mixto Editado'; i++) await sleep(100);
    assert2(app.store.config.widgets.goals[0].title, 'Mixto Editado');
    // Ocultar una barra y «qué cuenta» desde el panel, sin borrar su meta.
    await dom(chrome, `document.querySelector('.goal-card fieldset input[type=checkbox]').click()`);
    await waitDom(chrome.cdp, `!document.querySelector('.goal-card fieldset input[type=checkbox]').checked`);
    await dom(chrome, `document.querySelectorAll('.goal-card .row2 input[type=checkbox]')[1].click()`);
    await waitDom(chrome.cdp, `!document.querySelectorAll('.goal-card .row2 input[type=checkbox]')[1].checked`);
    await eventually(() => app.store.config.widgets.goals[0].bars[0].visible, false);
    await eventually(() => app.store.config.widgets.goals[0].showMetric, false);
    await chrome.cdp.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert2(await dom(chrome, `document.querySelector('.goal-card').scrollWidth <= document.querySelector('.goal-card').clientWidth`), true);
    await shot(chrome, '129-panel-estrecho.png');
  } finally { await closeAll(() => chrome && closeChrome(chrome), close); }
});

test('#129: Directo agrupa cajas y respeta visibilidad; overlay conserva cero, negativos y metas superadas en estrecho', { timeout: 90000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { bin, app, base, close } = ctx;
  let chrome;
  try {
    const title = 'Apoyos de una comunidad que comparte conocimiento · '.repeat(4);
    app.store.config.widgets.goals = [{
      id: 'mixta', title, visible: true, showMetric: true, css: '',
      bars: [
        { id: 'tw', platform: 'twitch', metric: 'follows', target: 20, visible: true },
        { id: 'yt', platform: 'youtube', metric: 'members', target: 5, visible: true },
      ],
    }];
    const set = (id, value) => fetch(`${base}/api/goals/mixta/bars/${id}/set`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value }),
    });
    await set('tw', -2);
    await set('yt', 7);
    chrome = await openChromePage(bin, `${base}/widget/goal?id=mixta&debug`);
    await chrome.cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitDom(chrome.cdp, `document.querySelectorAll('#bars .bar').length === 2`);
    assert2(await dom(chrome, `Array.from(document.querySelectorAll('.pct')).map(e => e.textContent)`), ['-2/20', '7/5']);
    assert2(await dom(chrome, goalFillPercents), [0, 100]);
    assert2(await dom(chrome, `document.querySelector('.goal').getBoundingClientRect().right <= innerWidth && document.querySelector('.goal').getBoundingClientRect().bottom <= innerHeight`), true);
    await shot(chrome, '129-overlay-estrecho-negativo-superado.png');
    await set('tw', 0);
    await set('yt', 5);
    await waitDom(chrome.cdp, `document.querySelector('.pct')?.textContent === '0/20'`);
    assert2(await dom(chrome, `document.querySelectorAll('.pct')[1].textContent`), '5/5');
    assert2(await dom(chrome, `document.querySelector('.goal').classList.contains('done')`), false);
    await set('tw', 20);
    await waitDom(chrome.cdp, `document.querySelector('.goal').classList.contains('done')`);
    await set('tw', 21);
    await waitDom(chrome.cdp, `document.querySelector('.pct')?.textContent === '21/20'`);
    assert2(await dom(chrome, `document.querySelector('.goal').classList.contains('done')`), true);
    await chrome.cdp.send('Page.navigate', { url: `${base}/#/directo` });
    await waitDom(chrome.cdp, `document.querySelectorAll('.goals .goal').length === 1`);
    assert2(await dom(chrome, `document.querySelectorAll('.goals .goal-bar').length`), 2);
    assert2(await dom(chrome, `document.querySelector('.goals .goal-title').textContent`), title);
    await shot(chrome, '129-directo-dos-barras.png');
    await putBox(app, { showMetric: false });
    await waitDom(chrome.cdp, `document.querySelectorAll('.goals .goal-metric').length === 0`);
    app.store.config.widgets.goals[0].bars[1].visible = false;
    await app.store.save('widgets');
    await waitDom(chrome.cdp, `document.querySelectorAll('.goals .goal-bar').length === 1`);
    await putBox(app, { visible: false });
    await waitDom(chrome.cdp, `document.querySelectorAll('.goals .goal').length === 0`);
  } finally { await closeAll(() => chrome && closeChrome(chrome), close); }
});

// Self-contained copy of design/overlay-navidad/theme-css/widgets/goal-principal.css.
const NAVIDAD_CSS = String.raw`
/* Navidad · Postal escarchada — goal «principal».
   Same layout, sizes and behaviour as «normal»; only colours, surfaces, glows and markers change:
   paper card with a white edge, pine progress with a small fir tree at the head, gold star marker. */
.root{
padding:0px 20px;
display:flex;
align-items:flex-start;
justify-content:flex-start;
}
.goal,
.goal.eg-card,
.goal.done {
  padding:0;
  background: transparent;
  border: 0;
  box-shadow: none;
  animation: none;
}
.goal {
  width: min(600px, 100%);
}
.goal::before,
.goal::after {
  display: none;
}

/* Card per goal: header (logo · star · metric · count)
   + thin progress line. Horizontal inset uses transparent
   borders so the fill's % width maps onto the track. */
.bar {
  height: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 0 24px;
  border: 0 solid transparent;
  border-width: 0 14px;
  border-radius: 14px;
  overflow: visible;
  background:
    url("data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='-12 -12 24 24' width='64' height='64'%3E%3Cg stroke='%2310233B' stroke-opacity='.07' stroke-width='1.2' fill='none' stroke-linecap='round'%3E%3Cpath d='M0-10V10M-8.7-5 8.7 5M-8.7 5 8.7-5'/%3E%3C/g%3E%3C/svg%3E") 0 0 / 64px 64px border-box,
    radial-gradient(circle at 20% 30%, rgba(255, 255, 255, .9) 0 1px, transparent 1.5px) 0 0 / 22px 22px border-box,
    linear-gradient(180deg, #fff, rgba(244, 249, 255, .94)) border-box;
  box-shadow:
    0 0 0 2px #fff,
    0 6px 24px rgba(0, 30, 70, .35),
    0 0 30px rgba(220, 240, 255, .45);
}
.bar + .bar {
  margin-top: 14px;
}

/* Logos at their own proportions */
.bar .pf-ico {
  flex: none;
}
.pf-twitch .pf-ico {
  width: 16px;
  height: 18px;
}
.pf-youtube .pf-ico {
  width: 21px;
  height: 15px;
}

/* Metric name: gold star + muted ink */
.metric {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: visible;
  font: 800 15px/1 var(--f-cond);
  letter-spacing: .08em;
  text-shadow: none;
}
.metric::before {
  content: "";
  flex: none;
  width: 12px;
  height: 12px;
  margin: -2.5px;   /* keeps the 7px footprint of the old diamond */
  background: url("data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='-10 -10 20 20'%3E%3Cpath d='M0-9 2.6-2.8 9-2.8 3.9 1.2 5.8 8 0 3.9-5.8 8-3.9 1.2-9-2.8-2.6-2.8z' fill='%23F4B731' stroke='%23C48A0A' stroke-width='.9' stroke-linejoin='round'/%3E%3C/svg%3E") center / contain no-repeat;
  transform: none;
  box-shadow: none;
}
.pf-twitch .metric {
  color: #4E6580;
}
.pf-youtube .metric {
  color: #4E6580;
}

/* Count */
.pct {
  font: 800 15px/1 var(--f-cond);
  letter-spacing: .06em;
  color: #10233B;
  text-shadow: none;
}

/* Track */
.bar::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 11px;
  height: 6px;
  border-radius: 3px;
  background: rgba(16, 35, 59, .10);
}

/* Fill: thin pine line (both platforms) with a small fir tree as its head */
.fill {
  inset: auto auto 11px 0;
  height: 6px;
  border-radius: 3px;
  z-index: 1;
  overflow: visible;
  background: linear-gradient(90deg, #174A35, #2E7D5B);
  box-shadow: none;
}
.fill::before {
  content: "";
  position: absolute;
  right: -8px;
  top: -14px;
  width: 16px;
  height: 21px;
  background: url("data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 52'%3E%3Cpath d='M20 2 7 20h7L4 33h9L2 46h36L27 33h9L26 20h7z' fill='%231F5E43'/%3E%3Crect x='17' y='46' width='6' height='6' fill='%236B3F1F'/%3E%3C/svg%3E") center / contain no-repeat;
  filter: drop-shadow(0 1px 0 rgba(255, 255, 255, .9));
}

/* Frost sheen (same as the alert card sweep) */
.fill::after {
  border-radius: inherit;
  background: linear-gradient(105deg,
    transparent 35%,
    rgba(255, 255, 255, .28) 48%,
    rgba(255, 255, 255, .08) 52%,
    transparent 65%);
  background-size: 260% 100%;
  background-position: 120% 0;
  animation: mirror 4s ease-out infinite;
}
@keyframes mirror {
  0% { background-position: 120% 0; }
  32%, 100% { background-position: -60% 0; }
}
@media (prefers-reduced-motion: reduce) {
  .fill::after { animation: none; }
}

body.slot .root { padding: 0; display: block; }
body.slot .goal { width: 100%; height: 52px; padding: 0; background: none; border: 0; box-shadow: none; }
body.slot .head { display: none; }
body.slot #bars { display: flex; flex-direction: row; gap: 20px; width: 100%; height: 52px; align-items: flex-end; padding: 0 0 9px; box-sizing: border-box; }
body.slot .bar { position: relative; flex: 1 1 0; min-width: 0; overflow: visible; height: 10px; margin: 0 0 0 32px; padding: 0; border: 0; border-radius: 9999px; background: rgba(16, 35, 59, .10); }
body.slot .bar + .bar { margin-top: 0; }
body.slot .bar { box-shadow: none; }
body.slot .bar::before { display: none; }
body.slot .fill { inset: 0 auto 0 0; height: auto; border-radius: inherit; }
body.slot .fill::before { top: -10px; right: -4px; width: 14px; height: 18px; }
body.slot .metric::before { display: none; }
body.slot .bar .metric { color: #4E6580; }
body.slot .bar .pf-ico { position: absolute; left: -32px; top: -14px; width: 22px; height: 22px; }
body.slot .metric { position: absolute; left: 0; top: -21px; max-width: calc(100% - 64px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 700 11px/1 var(--f-cond); letter-spacing: .1em; color: #4E6580; text-shadow: none; }
body.slot .bar .pct { position: absolute; right: 0; top: -24px; margin: 0; font: 800 17px/1 var(--f-cond); color: #10233B; text-shadow: none; }
body.slot .fill::after { background: linear-gradient(90deg, transparent, rgba(255, 255, 255, .55), transparent); background-size: 40% 100%; background-repeat: no-repeat; animation: shimmer 2.6s cubic-bezier(.2, .8, .2, 1) infinite; }
@keyframes shimmer { from { background-position: -60% 0; } to { background-position: 160% 0; } }
body.slot .goal.done { animation: none; }
@media (prefers-reduced-motion: reduce) { body.slot .fill::after { animation: none; } }
`;

test('overlay goal.html: Navidad fill and fir tree follow live values standalone and in a slot', { timeout: 90000 }, async t => {
  const ctx = await start(t);
  if (!ctx) return;
  const { bin, base, close } = ctx;
  let chrome;
  try {
    const call = async (method, url, body) => {
      const res = await fetch(base + url, {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await res.json();
      assert.equal(res.status, 200, `${method} ${url}: ${result.error || ''}`);
      return result;
    };
    const post = (url, body) => call('POST', url, body);
    const { goal } = await call('PUT', '/api/goals/principal', {
      title: 'Navidad', metric: 'bits', target: 10, css: NAVIDAD_CSS,
    });
    const { overlay } = await post('/api/custom-overlays', { name: 'Navidad', js: `
      antena.slots.place({ goal: { widget: 'goal', params: { id: 'principal' }, rect: [30, 40, 560, 200], enter: 'none' } });
    ` });
    const defects = [];
    for (const [mode, url, doc, headOffset] of [
      ['standalone', '/widget/goal?id=principal', 'document', 0],
      ['slot', `/custom/${overlay.id}`, `document.querySelector('iframe.widget-slot')?.contentDocument`, -3],
    ]) {
      await post('/api/goals/principal/set', { value: 0 });
      chrome = await openChromePage(bin, base + url);
      const fill = `(${doc})?.querySelector('#bars .fill')`;
      const valueText = `(${doc})?.querySelector('#bars .pct')?.textContent`;
      await waitDom(chrome.cdp, `${valueText} === '0/10'`, { timeoutMs: 12000 });
      assert.equal(await dom(chrome, `(${doc}).body.classList.contains('slot')`), mode === 'slot');
      await dom(chrome, `window.navidadFill = ${fill}; true`);
      const samples = [];
      for (const value of [0, 3, 7, 10]) {
        if (value !== 0) {
          const { value: updated } = await post(`/api/goals/principal/bars/${goal.bars[0].id}/set`, { value });
          assert.equal(updated, value);
        }
        await waitDom(chrome.cdp, `${valueText} === '${value}/10'`, { timeoutMs: 12000 });
        const sample = await dom(chrome, `(async () => {
          const doc = (${doc}), view = doc.defaultView;
          const fill = ${fill}, track = fill.parentElement;
          // Wait for the progress transition, not the theme's infinite sheen.
          await Promise.all(fill.getAnimations().filter(a => a instanceof view.CSSTransition).map(a => a.finished));
          const g = (${goalFillGeometry})(track);
          const tree = view.getComputedStyle(fill, '::before');
          const expectedWidth = g.trackWidth * ${value} / 10;
          const treeX = g.edge - parseFloat(tree.right) - parseFloat(tree.width) / 2 - g.left;
          const treeY = g.top + parseFloat(tree.top) + 3;
          return { ...g, expectedWidth, treeX, inlineWidth: fill.style.width,
            sameFill: fill === window.navidadFill,
            themed: view.getComputedStyle(track).overflow === 'visible' && tree.backgroundImage.includes('data:image/svg+xml'),
            treeHit: doc.elementFromPoint(g.left + expectedWidth + (${headOffset}), treeY) === fill };
        })()`);
        assert.equal(sample.sameFill, true, `${mode}: a live update must not reload or replace the fill`);
        assert.equal(sample.themed, true, `${mode}: the Navidad CSS is active`);
        samples.push(`${sample.visible.toFixed(1)}/${sample.trackWidth.toFixed(1)}px, tree x=${sample.treeX.toFixed(1)}, inline width=${sample.inlineWidth || '(unset)'}`);
        if (Math.abs(sample.visible - sample.expectedWidth) > 2 ||
            Math.abs(sample.fillWidth - sample.expectedWidth) > 2 || Math.abs(sample.fillLeft) > 2 ||
            Math.abs(sample.treeX - (sample.expectedWidth + headOffset)) > 2 || !sample.treeHit) {
          defects.push(`${mode} ${value}/10: expected fill ${sample.expectedWidth.toFixed(1)}px, saw ${samples.at(-1)}`);
        }
      }
      t.diagnostic(`${mode}, 0/10 → 3/10 → 7/10 → 10/10: ${samples.join('; ')}`);
      await closeChrome(chrome); chrome = null;
    }
    assert.deepEqual(defects, [], 'Visible Navidad fill and fir-tree head must follow progress');
  } finally { await closeAll(() => chrome && closeChrome(chrome), close); }
});

// Espera a que el valor guardado llegue (sondeo, no un sleep fijo): en un runner lento el guardado
// tras un clic tarda más de 300 ms (#83). Si no llega en el plazo, falla con el último valor visto.
async function eventually(read, expected, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs;
  let actual = await read();
  while (actual !== expected && Date.now() < until) { await sleep(50); actual = await read(); }
  assert2(actual, expected);
}

function assert2(actual, expected) {
  const { strictEqual, deepEqual } = await0();
  if (Array.isArray(expected)) deepEqual(actual, expected); else strictEqual(actual, expected);
}
function await0() { return { strictEqual: (a, b) => { if (a !== b) throw new Error(`esperaba ${b}, hubo ${a}`); }, deepEqual: (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`esperaba ${JSON.stringify(b)}, hubo ${JSON.stringify(a)}`); } }; }
