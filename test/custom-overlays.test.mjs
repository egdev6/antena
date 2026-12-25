import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { fakeMeld } from './helpers/fake-meld.mjs';
import { closeChrome, findChrome, openChromePage, waitDom } from './helpers/react-browser.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';
import { tempDir } from './helpers/temp-dir.mjs';

async function start(dataDir) {
  dataDir ??= await tempDir('egdev-custom-overlays-');
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), log: () => {} });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const raw = (method, p, body, headers = {}) => fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const call = async (method, p, body) => {
    const r = await raw(method, p, body);
    const d = await r.json(); if (!r.ok) throw Object.assign(new Error(d.error), { status: r.status }); return d;
  };
  return { app, base, raw, call, dataDir, close: () => new Promise(r => { app.meld.stop(); app.server.closeAllConnections(); app.server.close(r); }) };
}

async function sse(url) {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  const order = [];   // every event name in arrival order
  async function next(name, pred = () => true, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const i = events.findIndex(e => e.event === name && pred(e.data));
      if (i >= 0) return events.splice(i, 1)[0].data;
      if (Date.now() > deadline) throw new Error(`no "${name}" event within ${timeoutMs} ms`);
      const { value, done } = await Promise.race([reader.read(), new Promise(r => setTimeout(() => r({ value: null }), 100))]);
      if (done) throw new Error('stream closed');
      if (!value) continue;
      buf += dec.decode(value, { stream: true });
      let k;
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, k); buf = buf.slice(k + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (ev && data) { events.push({ event: ev, data: JSON.parse(data) }); order.push(ev); }
      }
    }
  }
  return { next, order, close: () => ctrl.abort() };
}

const SAMPLE = { name: 'Marco cámara', html: '<div class="frame">hola</div>', css: '.frame{border:4px solid red}', js: 'document.body.dataset.ready = "1";', width: 1280, height: 720 };

test('custom overlays: create with defaults, read, list, edit and delete through the API', async () => {
  const { call, close } = await start();
  try {
    assert.deepEqual((await call('GET', '/api/custom-overlays')).overlays, []);
    const { overlay } = await call('POST', '/api/custom-overlays', { name: 'Vacío' });
    assert.match(overlay.id, /^[a-z0-9-]+$/);
    assert.deepEqual({ ...overlay, id: undefined, updatedAt: undefined }, {
      id: undefined, updatedAt: undefined, name: 'Vacío', html: '', css: '', js: '', width: 1920, height: 1080, transparent: true,
      // S11: un overlay nuevo no pide ni tiene nada aprobado.
      requestedPermissions: [], permissions: [], approvedAt: 0, approvedUpdatedAt: 0, reapprovalRequired: false,
      // #344: no settings fields or values until the overlay declares them.
      fields: [], values: {},
    });
    assert.equal(typeof overlay.updatedAt, 'number');
    const full = (await call('POST', '/api/custom-overlays', SAMPLE)).overlay;
    assert.equal(full.js, SAMPLE.js);
    assert.deepEqual((await call('GET', '/api/custom-overlays')).overlays.map(o => o.name), ['Vacío', 'Marco cámara']);
    assert.equal((await call('GET', '/api/custom-overlays/' + full.id)).overlay.html, SAMPLE.html);
    const edited = (await call('PUT', '/api/custom-overlays/' + full.id, { css: '.frame{border:0}', transparent: false })).overlay;
    assert.equal(edited.css, '.frame{border:0}');
    assert.equal(edited.transparent, false);
    assert.equal(edited.html, SAMPLE.html);
    assert.ok(edited.updatedAt >= full.updatedAt);
    await call('DELETE', '/api/custom-overlays/' + overlay.id);
    assert.deepEqual((await call('GET', '/api/custom-overlays')).overlays.map(o => o.id), [full.id]);
    await assert.rejects(call('GET', '/api/custom-overlays/nope'), e => e.status === 404);
    await assert.rejects(call('PUT', '/api/custom-overlays/nope', { name: 'x' }), e => e.status === 404);
    await assert.rejects(call('DELETE', '/api/custom-overlays/nope'), e => e.status === 404);
  } finally { await close(); }
});

test('custom overlays: invalid input is rejected with 400 and leaves stored overlays unchanged', async () => {
  const { call, close } = await start();
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', SAMPLE);
    const before = await call('GET', '/api/custom-overlays');
    const bad = [
      ['POST', '/api/custom-overlays', {}, /nombre/i],
      ['POST', '/api/custom-overlays', { name: '   ' }, /nombre/i],
      ['POST', '/api/custom-overlays', { name: 'x', width: 10 }, /ancho/i],
      ['POST', '/api/custom-overlays', { name: 'x', height: 99999 }, /alto/i],
      ['POST', '/api/custom-overlays', { name: 'x', html: 5 }, /html/i],
      ['POST', '/api/custom-overlays', { name: 'x', js: 'a'.repeat(600_000) }, /grande/i],
      ['PUT', '/api/custom-overlays/' + overlay.id, { width: 'ancho' }, /ancho/i],
      ['PUT', '/api/custom-overlays/' + overlay.id, { name: '' }, /nombre/i],
    ];
    for (const [m, p, body, msg] of bad) await assert.rejects(call(m, p, body), e => e.status === 400 && msg.test(e.message), `${m} ${JSON.stringify(body).slice(0, 60)}`);
    assert.deepEqual(await call('GET', '/api/custom-overlays'), before);
  } finally { await close(); }
});

test('custom overlays persist across restarts', async () => {
  const first = await start();
  let overlay;
  try {
    ({ overlay } = await first.call('POST', '/api/custom-overlays', SAMPLE));
    await first.app.store.chain;
  } finally { await first.close(); }   // a failing assertion must never leave the app (and its server) open
  const second = await start(first.dataDir);
  try {
    assert.equal((await second.call('GET', '/api/custom-overlays/' + overlay.id)).overlay.js, SAMPLE.js);
  } finally { await second.close(); }
});

test('slots: shell validates messages, limits, URLs and nesting without changing accepted slots', { timeout: 60000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local');
  const { app, base, call, close } = await start();
  let chrome;
  try {
    const inner = (await call('POST', '/api/custom-overlays', {name:'Inner', html:'<div id="inside">inner</div>', js:`
      antena.slots.place({ nested:{widget:'custom',params:{id:'another'},rect:[0,0,100,100]} });
      function reportColor() { top.postMessage({testInnerColor:getComputedStyle(document.getElementById('inside')).color}, '*'); }
      new MutationObserver(reportColor).observe(document.head,{childList:true,subtree:true,characterData:true}); reportColor();
    `})).overlay;
    const outer = (await call('POST', '/api/custom-overlays', {name:'Outer', js:`
      console.warn = message => parent.postMessage({testWarning:String(message)}, '*');
      addEventListener('message', e => { if (e.source !== parent || !e.data?.test) return;
        if (e.data.test === 'place') antena.slots.place(e.data.slots, e.data.options);
        else if (e.data.test === 'burst') { for (let n=0;n<100;n++) antena.slots.place({rate:{widget:'chat',rect:[n,0,100,100]}}); }
        else if (e.data.test === 'stream') { let n=0; const timer=setInterval(() => { antena.slots.place({rate:{widget:'chat',rect:[n++,0,100,100]}}); if (n===50) clearInterval(timer); }, 5); }
        else antena.slots.clear(e.data.name);
      });
      parent.postMessage({testReady:true}, '*');
    `})).overlay;
    chrome = await openChromePage(bin, base + '/custom/' + outer.id);
    const c = chrome.cdp;
    await waitDom(c, "!!document.querySelector('#frame')?.contentWindow");
    await evaluateChrome(c, `window.slotWarnings=[]; window.innerColors=[]; addEventListener('message', e => {if (e.data?.testWarning) slotWarnings.push(e.data.testWarning); if(e.data?.testInnerColor) innerColors.push(e.data.testInnerColor)});`);
    const send = async (slots, options = {duration:0}) => {
      await evaluateChrome(c, `document.querySelector('#frame').contentWindow.postMessage(${JSON.stringify({test:'place',slots,options})}, '*')`);
      await new Promise(r => setTimeout(r, 120));
    };
    await new Promise(r => setTimeout(r, 400));
    await send({good:{widget:'chat',params:{variant:'horizontal'},rect:[10,20,100,120],css:'.root{color:rgb(1,2,3)}'}});
    await waitDom(c, `!!document.querySelector('iframe[src^="/widget/chat"]')?.contentDocument?.querySelector('.root')`);
    assert.equal(await evaluateChrome(c, `new URL(document.querySelector('iframe[src^="/widget/chat"]').src).searchParams.get('variant')`), 'horizontal');
    await waitDom(c, `getComputedStyle(document.querySelector('iframe[src^="/widget/chat"]').contentDocument.querySelector('.root')).color === 'rgb(1, 2, 3)'`);
    const invalid = [
      {widget:'https://evil.example/',rect:[0,0,100,100]}, {widget:'chat',params:{url:'https://evil.example'},rect:[0,0,100,100]},
      {widget:'chat',rect:[0,0,0,100]}, {widget:'chat',rect:[0,0,4321,100]}, {widget:'chat',rect:[999999,0,100,100]},
      {widget:'custom',params:{id:outer.id},rect:[0,0,100,100]}, {widget:'viewers',params:{layout:'row'},rect:[0,0,100,100]},
      {widget:'chat',rect:[0,0,100,100],css:'body{background:image-set("/sd/pausa" 1x)}'},
      {widget:'chat',rect:[0,0,100,100],css:'body{background:u\\72l("/sd/pausa")}'},
      {widget:'chat',rect:[0,0,100,100],css:'@import "/sd/pausa";'},
      {widget:'chat',rect:[0,0,100,100],css:'body{background:-webkit-image-set("/sd/pausa" 1x)}'},
      {widget:'chat',rect:[0,0,100,100],css:'@font-face{font-family:x;src:url(/sd/pausa)}'},
      {widget:'chat',rect:[0,0,100,100],css:'body{--a:url(/sd/pausa);background:var(--a)}'},
      {widget:'chat',rect:[0,0,100,100],css:'@IMPORT "/sd/pausa";'},
      {widget:'chat',rect:[0,0,100,100],css:'.root{&{background:image("/sd/pausa")}}'},
      {widget:'chat',rect:[0,0,100,100],css:'@namespace s "/sd/pausa";'},
      {widget:'chat',rect:[0,0,100,100],css:'body{background:src("/sd/pausa")}'},
      {widget:'chat',rect:[0,0,100,100],css:'@counter-style s{system:cyclic;symbols:url(/sd/pausa)}'},
      {widget:'custom',params:{id:'../sd'},rect:[0,0,100,100]},
      {widget:'chat',rect:[3841,0,10,10]},
      {widget:'chat',rect:[0,0,100,100],css:'body{background:u/**/rl("/sd/pausa")}'},

    ];
    for (const slot of invalid) await send({bad:slot});
    assert.equal(await evaluateChrome(c, `document.querySelectorAll('iframe').length`), 2);
    assert.equal(await evaluateChrome(c, `slotWarnings.length`), invalid.length);
    // CSS requested by the opaque frame must not gain same-origin access to mutating /sd routes.
    const paused = app.engine.pauseState().paused;
    await send({attack:{widget:'chat',rect:[0,0,100,100],css:'body{background-image:url("/sd/pausa")}'}});
    await new Promise(r => setTimeout(r, 300));
    assert.equal(app.engine.pauseState().paused, paused, 'slot CSS cannot execute a same-origin action');
    assert.equal(await evaluateChrome(c, `document.querySelectorAll('iframe').length`), 2);
    assert.equal(await evaluateChrome(c, `slotWarnings.length`), invalid.length + 1);
    await evaluateChrome(c, `dispatchEvent(new MessageEvent('message', {source:window,origin:'null',data:{antena:1,slots:{op:'place',slots:{bad:{widget:'chat',rect:[0,0,100,100]}}}}}))`);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(await evaluateChrome(c, `document.querySelectorAll('iframe').length`), 2);
    assert.equal(await evaluateChrome(c, `slotWarnings.length`), invalid.length + 1);
    await send({full:{widget:'alerts',fit:'canvas',rect:[10,20,100,100],enter:'none'}});
    await waitDom(c, `!!document.querySelector('iframe[src^="/overlay"]')`);
    const full = await evaluateChrome(c, `(() => {const r=document.querySelector('iframe[src^="/overlay"]').getBoundingClientRect(); return [r.x,r.y,r.width,r.height,innerWidth,innerHeight]})()`);
    assert.deepEqual(full.slice(0,4), [0,0,...full.slice(4)]);
    await send({inner:{widget:'custom',params:{id:inner.id},fit:'canvas',rect:[0,0,100,100],css:'#inside{color:rgb(1,2,3)}'}});
    await waitDom(c, `!!document.querySelector('iframe[src^="/custom/${inner.id}?"]')?.contentDocument?.querySelector('#frame')`);
    await waitDom(c, `innerColors.includes('rgb(1, 2, 3)')`);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(await evaluateChrome(c, `document.querySelector('iframe[src^="/custom/${inner.id}?"]').contentDocument.querySelectorAll('iframe').length`), 1);
    const extra = Object.fromEntries(Array.from({length:10}, (_,i) => ['s'+i,{widget:'ticker',rect:[0,0,10,10]}]));
    await send(extra);
    assert.equal(await evaluateChrome(c, `document.querySelectorAll('iframe').length`), 13, '12 slots and the sandbox frame');
    assert.equal(await evaluateChrome(c, `slotWarnings.length`), invalid.length + 2);
    const longVariant = 'a'.repeat(257);
    await send({good:{widget:'chat',params:{variant:longVariant},rect:[10,20,100,120]}}, {duration:60001,delay:0});
    await waitDom(c, `new URL(document.querySelector('iframe[src^="/widget/chat"]').src).searchParams.get('variant') === ${JSON.stringify(longVariant)}`);
    assert.equal(await evaluateChrome(c, `slotWarnings.length`), invalid.length + 2);
    await evaluateChrome(c, `document.querySelector('#frame').contentWindow.postMessage({test:'clear',name:'good'}, '*')`);
    await waitDom(c, `!document.querySelector('iframe[src^="/widget/chat"]')`);
    assert.equal(await evaluateChrome(c, `document.querySelectorAll('iframe').length`), 12);
    await evaluateChrome(c, `document.querySelector('#frame').contentWindow.postMessage({test:'clear'}, '*')`);
    await waitDom(c, `document.querySelectorAll('iframe').length === 1`);
    await evaluateChrome(c, `document.querySelector('#frame').contentWindow.postMessage({test:'burst'}, '*')`);
    await waitDom(c, `document.querySelector('iframe[src^="/widget/chat"]')?.style.left === '99px'`);
    assert.equal(await evaluateChrome(c, `document.querySelectorAll('iframe').length`), 2, 'burst is coalesced into one slot');
    await evaluateChrome(c, `window.rateTimes=[]; window.rateObserver=new MutationObserver(records => {if (records.some(r => r.attributeName === 'style')) rateTimes.push(performance.now())}); rateObserver.observe(document.querySelector('iframe[src^="/widget/chat"]'),{attributes:true}); document.querySelector('#frame').contentWindow.postMessage({test:'stream'}, '*')`);
    await waitDom(c, `document.querySelector('iframe[src^="/widget/chat"]')?.style.left === '49px'`);
    const times = await evaluateChrome(c, `rateObserver.disconnect(); rateTimes`);
    assert.ok(times.length >= 2 && times.length <= 7, `coalesced 50 requests: ${times.length} updates`);
    assert.ok(times.every((time, index) => index === 0 || time - times[index-1] >= 45), `updates limited to 20/s: ${times}`);
  } finally { if (chrome) await closeChrome(chrome); await close(); }
});

test('the shell page embeds user code in a sandboxed iframe and never inlines it', async () => {
  const { raw, call, close } = await start();
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', SAMPLE);
    const r = await raw('GET', '/custom/' + overlay.id);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    const html = await r.text();
    assert.match(html, /<iframe[^>]+sandbox="allow-scripts"/);
    assert.doesNotMatch(html, /allow-same-origin/);
    assert.equal(html.includes(SAMPLE.js), false);
    assert.equal((await raw('GET', '/custom/nope')).status, 404);
  } finally { await close(); }
});

test('the frame serves the user html, css and js under a CSP sandbox (opaque origin)', async () => {
  const { raw, call, close } = await start();
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', { ...SAMPLE, html: '<p>a</p></body><script>x</script>' });
    const r = await raw('GET', `/custom/${overlay.id}/frame`);
    assert.equal(r.status, 200);
    const csp = r.headers.get('content-security-policy') || '';
    assert.match(csp, /(^|;)\s*sandbox allow-scripts\s*(;|$)/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    const html = await r.text();
    assert.ok(html.includes('<p>a</p></body><script>x</script>'));
    assert.ok(html.includes(SAMPLE.css));
    assert.ok(html.includes(SAMPLE.js));
    assert.equal((await raw('GET', '/custom/nope/frame')).status, 404);
  } finally { await close(); }
});

test('requests from the opaque sandbox origin cannot change anything', async () => {
  const { app, raw, close } = await start();
  try {
    const opaque = { Origin: 'null', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
    const before = JSON.stringify(app.store.config.customOverlays);
    const paused = app.engine.pauseState().paused;
    for (const [m, p, body] of [['POST', '/api/pause'], ['POST', '/api/custom-overlays', { name: 'x' }], ['POST', '/api/config/set', { path: 'port', value: 1 }]]) {
      const r = await raw(m, p, body, opaque);
      assert.equal(r.status, 403, `${m} ${p}`);
    }
    assert.equal(app.engine.pauseState().paused, paused);
    assert.equal(JSON.stringify(app.store.config.customOverlays), before);
    const sd = await raw('GET', '/sd/pausa', undefined, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'image' });
    assert.equal(sd.status, 403);
    assert.equal(app.engine.pauseState().paused, paused);
  } finally { await close(); }
});

test('panel gets the full list and widget clients get only versions on every change', async () => {
  const { base, call, close } = await start();
  const panel = await sse(base + '/api/stream?client=panel');
  const widget = await sse(base + '/api/stream?client=widget');
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', SAMPLE);
    const list = await panel.next('customOverlays', d => d.some(o => o.id === overlay.id));
    assert.equal(list.find(o => o.id === overlay.id).js, SAMPLE.js);
    const v1 = await widget.next('customOverlayVersions', d => overlay.id in d);
    assert.deepEqual(Object.keys(v1), [overlay.id]);
    assert.equal(typeof v1[overlay.id], 'number');
    await new Promise(r => setTimeout(r, 5));
    await call('PUT', '/api/custom-overlays/' + overlay.id, { css: 'x{}' });
    const v2 = await widget.next('customOverlayVersions', d => d[overlay.id] > v1[overlay.id]);
    assert.ok(v2[overlay.id] > v1[overlay.id]);
    await call('DELETE', '/api/custom-overlays/' + overlay.id);
    await widget.next('customOverlayVersions', d => !(overlay.id in d));
    assert.deepEqual(await panel.next('customOverlays', d => d.length === 0), []);
  } finally { panel.close(); widget.close(); await close(); }
});

test('custom overlays appear in /api/sources and /api/state', async () => {
  const { call, close } = await start();
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', SAMPLE);
    const { sources } = await call('GET', '/api/sources');
    const s = sources.find(x => x.id === 'custom-' + overlay.id);
    assert.ok(s, 'source listed');
    assert.equal(s.path, '/custom/' + overlay.id);
    assert.equal(s.width, 1280);
    assert.equal(s.height, 720);
    assert.match(s.name, /Marco cámara/);
    const state = await call('GET', '/api/state');
    assert.deepEqual(state.customOverlays.map(o => o.id), [overlay.id]);
  } finally { await close(); }
});

test('the generic config write paths enforce the same overlay rules as /api/custom-overlays', async () => {
  const { raw, call, close } = await start();
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', SAMPLE);
    const before = await call('GET', '/api/custom-overlays');
    const item = { ...overlay };
    const bad = [
      ['PUT', '/api/config', { customOverlays: [{ ...item, js: 'x'.repeat(600_000) }] }, /grande/i],
      ['PUT', '/api/config', { customOverlays: [{ ...item, id: 'A/b<c' }] }, /id/i],
      ['PUT', '/api/config', { customOverlays: [item, { ...item, name: 'otro' }] }, /repetido/i],
      ['PUT', '/api/config', { customOverlays: [{ ...item, name: '' }] }, /nombre/i],
      ['PUT', '/api/config', { customOverlays: 'nada' }, /lista/i],
      ['POST', '/api/config/set', { path: 'customOverlays', value: [{ ...item, width: 5 }] }, /ancho|16/i],
      ['POST', '/api/config/set', { path: 'customOverlays.0.width', value: 5 }, /ancho|16/i],
      ['POST', '/api/config/set', { path: 'customOverlays.0.js', value: 'x'.repeat(600_000) }, /grande/i],
    ];
    for (const [m, p, body, msg] of bad) {
      const r = await raw(m, p, body);
      const d = await r.json();
      assert.equal(r.status, 400, `${m} ${p} ${JSON.stringify(body).slice(0, 80)}`);
      assert.match(d.error, msg);
    }
    assert.deepEqual(await call('GET', '/api/custom-overlays'), before);
  } finally { await close(); }
});

test('editing overlays through the generic config paths bumps their version so open shells reload', async () => {
  const { base, call, close } = await start();
  const s = await sse(base + '/api/stream?client=widget');
  try {
    const a = (await call('POST', '/api/custom-overlays', { name: 'A', js: 'a' })).overlay;
    const b = (await call('POST', '/api/custom-overlays', { name: 'B', js: 'b' })).overlay;
    await s.next('customOverlayVersions', d => b.id in d);
    await call('PUT', '/api/config', { customOverlays: [{ ...a, js: 'a2' }, b] });
    const v1 = await s.next('customOverlayVersions', d => d[a.id] > a.updatedAt);
    assert.equal(v1[b.id], b.updatedAt, 'an unchanged overlay keeps its version');
    assert.equal((await call('GET', '/api/custom-overlays/' + a.id)).overlay.js, 'a2');
    await call('POST', '/api/config/set', { path: 'customOverlays.1.css', value: 'p{}' });
    const v2 = await s.next('customOverlayVersions', d => d[b.id] > b.updatedAt);
    assert.equal(v2[a.id], v1[a.id]);
    assert.equal((await call('GET', '/api/custom-overlays/' + b.id)).overlay.css, 'p{}');
  } finally { s.close(); await close(); }
});

// ---------- S6: datos en vivo de solo lectura dentro del marco opaco ----------

test('el SDK de los overlays se sirve como JavaScript y no lo captura la ruta de overlays', async () => {
  const { raw, close } = await start();
  try {
    const r = await raw('GET', '/custom/sdk.js');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/javascript/);
    const src = await r.text();
    // Declara la API pública, los seis eventos de la especificación (S6) y las escenas al aire.
    for (const ev of ['alert', 'chat', 'viewers', 'widgets', 'interactive', 'theme', 'scene']) assert.ok(src.includes(`'${ev}'`), `el SDK documenta el evento ${ev}`);
    // Solo habla con su shell: la petición de acción va por postMessage al padre (S11b) y el SDK
    // nunca llama a la API de antena (el marco es opaco y no tiene acceso a ella).
    assert.match(src, /win\.parent\.postMessage\(/);
    assert.match(src, /antena: 1, run: \{ reqId/);
    assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|EventSource/);
  } finally { await close(); }
});

test('el marco carga el SDK antes del css y del js del usuario', async () => {
  const { raw, call, close } = await start();
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', { ...SAMPLE, css: '/*css-del-usuario*/', js: '/*js-del-usuario*/' });
    const r = await raw('GET', `/custom/${overlay.id}/frame`);
    const html = await r.text();
    const sdk = html.indexOf('<script src="/custom/sdk.js"></script>');
    assert.ok(sdk > 0, 'el marco incluye el script del SDK');
    assert.ok(sdk < html.indexOf('<body'), 'el SDK va en el head, no al final del body');
    assert.ok(sdk < html.indexOf('/*css-del-usuario*/'), 'el SDK se carga antes del css del usuario');
    assert.ok(sdk < html.indexOf('/*js-del-usuario*/'), 'el SDK se carga antes del js del usuario');
    // Es un script clásico (sin defer/async/module): `antena` existe cuando corre el código del usuario.
    assert.doesNotMatch(html.slice(sdk, sdk + 80), /defer|async|type=/);
    // Y sigue sirviéndose con el CSP de sandbox que da el origen opaco.
    assert.match(r.headers.get('content-security-policy') || '', /sandbox allow-scripts/);
  } finally { await close(); }
});

test('los clientes widget reciben la alerta pública saneada y el overlay de alertas la completa', async () => {
  const { base, call, close } = await start();
  const widget = await sse(base + '/api/stream?client=widget');
  const overlayKind = await sse(base + '/api/stream?client=overlay');
  try {
    await call('POST', '/api/simulate', { type: 'follow', vars: { user: 'a' } });
    const pub = await widget.next('publicAlert', d => d.vars?.user === 'a');
    // Solo lo público: ni acciones, ni aspecto, ni tts, ni css global de la configuración.
    assert.deepEqual(Object.keys(pub).sort(), ['at', 'durationMs', 'icon', 'platform', 'sub', 'text', 'title', 'type', 'vars']);
    assert.equal(pub.type, 'follow');
    assert.equal(pub.title, 'Nuevo seguidor');
    assert.equal(pub.text, 'a');
    assert.deepEqual(Object.keys(pub.vars), ['user']);
    // El overlay de alertas sigue recibiendo la alerta completa; los widgets nunca la reciben.
    const full = await overlayKind.next('alert', d => d.vars?.user === 'a');
    assert.ok(Array.isArray(full.actions), 'la alerta completa del overlay conserva sus acciones');
    await assert.rejects(widget.next('alert', () => true, 300), /no "alert"/, 'un widget no recibe la alerta completa');
    await assert.rejects(overlayKind.next('publicAlert', () => true, 300), /no "publicAlert"/, 'el overlay de alertas no recibe la pública');
  } finally { widget.close(); overlayKind.close(); await close(); }
});

test('los clientes widget reciben el snapshot de espectadores y sus cambios', async () => {
  const { base, call, close } = await start();
  const widget = await sse(base + '/api/stream?client=widget');
  try {
    const snap = await widget.next('viewers', d => d?.twitch);
    assert.deepEqual(Object.keys(snap.twitch).sort(), ['current', 'live', 'peak', 'record']);
    assert.equal('settings' in snap, false, 'widgets only get public counts');
    // Los otros snapshots iniciales del cliente widget siguen llegando (comportamiento previo).
    assert.ok(await widget.next('widgets', d => !!d.totals), 'widgets sigue llegando al conectar');
    assert.ok(await widget.next('interactive', d => !!d.questions), 'interactive sigue llegando al conectar');
    await call('PUT', '/api/viewers/records/twitch', { value: 42 });
    const next = await widget.next('viewers', d => d.twitch?.record === 42);
    assert.equal(next.twitch.record, 42);
  } finally { widget.close(); await close(); }
});

test('los clientes panel siguen recibiendo los cambios de espectadores', async () => {
  const { base, call, close } = await start();
  const panel = await sse(base + '/api/stream?client=panel');
  try {
    await call('PUT', '/api/viewers/records/twitch', { value: 7 });
    const snap = await panel.next('viewers', d => d.platforms.twitch.record === 7);
    assert.equal(snap.platforms.twitch.record, 7);
  } finally { panel.close(); await close(); }
});

test('la shell retransmite con postMessage a un origen opaco y solo atiende a su propio marco', async () => {
  const { raw, call, close } = await start();
  try {
    const { overlay } = await call('POST', '/api/custom-overlays', SAMPLE);
    const html = await (await raw('GET', '/custom/' + overlay.id)).text();
    // Destino '*' obligatorio: el marco es de origen opaco.
    assert.match(html, /contentWindow\.postMessage\(\s*\{\s*antena:\s*1,\s*event/);
    assert.match(html, /\}, '\*'\)/);
    // S11b: sí atiende mensajes, pero solo de su propio marco (el iframe que embebe) y solo
    // peticiones de acción; la petición sale a la ruta fija de ESTE overlay, nunca a una URL
    // que elija el mensaje. La shell no hace ninguna otra petición por culpa del marco.
    assert.match(html, /addEventListener\('message'/);
    assert.match(html, /event\.source !== frame\.contentWindow/);
    assert.ok(html.includes("'/api/custom-overlays/' + encodeURIComponent(id) + '/action'"), 'la ruta es fija y de este overlay');
    assert.doesNotMatch(html, /\bfetch\([^)]*run\.|\bfetch\([^)]*data\./);
    // Un overlay propio nunca es cliente «overlay»: no toca la cola de alertas.
    assert.doesNotMatch(html, /api\/overlay\/shown/);
    assert.doesNotMatch(html, /client=overlay|'overlay'/);
  } finally { await close(); }
});

test('scene: solo los widgets que lo piden reciben las escenas al aire; sin programa, lista vacía', async () => {
  const app = await start();
  const optIn = await sse(app.base + '/api/stream?client=widget&scene=1');
  const legacy = await sse(app.base + '/api/stream?client=widget');
  try {
    assert.deepEqual(await optIn.next('scene'), [], 'sin programa conectado no hay escena al aire');
    await assert.rejects(legacy.next('scene', () => true, 300), /no "scene"/, 'un widget que no lo pide conserva su stream de siempre');
  } finally { optIn.close(); legacy.close(); await app.close(); }
});

test('scene: sigue a la escena al aire de Meld, sin repetir por cambios ajenos, y se vacía al desconectar', async () => {
  const meldSrv = fakeMeld();
  await new Promise(r => meldSrv.server.listen(0, '127.0.0.1', r));
  const { app, base, call, close } = await start();
  let widget, legacy;
  try {
    await call('POST', '/api/meld/connect', { url: `ws://127.0.0.1:${meldSrv.server.address().port}` });
    for (let i = 0; i < 80 && app.meld.status.state !== 'conectado'; i++) await new Promise(r => setTimeout(r, 25));
    assert.equal(app.meld.status.state, 'conectado', 'el Meld simulado no conectó');
    widget = await sse(base + '/api/stream?client=widget&scene=1');
    legacy = await sse(base + '/api/stream?client=widget');
    const first = await widget.next('scene', d => d.length > 0);
    assert.deepEqual(first, [{ id: 's1', name: 'Cámara' }], 'solo id y nombre: ni capas, ni urls, ni la lista completa');

    meldSrv.setCurrentScenes(['s2']);
    assert.deepEqual(await widget.next('scene', d => d[0]?.id === 's2'), [{ id: 's2', name: 'Pantalla' }]);

    meldSrv.addTrack('t2');   // cambia la sesión, no la escena al aire
    await new Promise(r => setTimeout(r, 200));
    meldSrv.setCurrentScenes(['s1', 's2']);   // horizontal + vertical al aire
    // The very next scene frame must be the two-scene list: a duplicate sent for the track change would come first.
    assert.deepEqual(await widget.next('scene'), [{ id: 's1', name: 'Cámara' }, { id: 's2', name: 'Pantalla' }],
      'un cambio de sesión sin cambio de escena no se reenvía; dos escenas al aire llegan juntas');

    await call('POST', '/api/meld/disconnect');
    assert.deepEqual(await widget.next('scene', d => d.length === 0), [], 'al desconectar no queda una escena vieja');
    await assert.rejects(legacy.next('scene', () => true, 300), /no "scene"/, 'el widget sin opt-in nunca recibe scene');
  } finally {
    widget?.close(); legacy?.close();
    await close();
    await new Promise(r => meldSrv.server.close(r));
  }
});

test('scene: la foto de la shell también llega por WebSocket sin programa, como último frame inicial', async () => {
  const { base, close } = await start();
  const ws = new WebSocket(`ws://127.0.0.1:${new URL(base).port}/api/stream?client=widget&themeInfo=1&customTheme=1&scene=1`);
  let text = '';
  ws.onmessage = e => { text += e.data; };
  try {
    await new Promise(r => setTimeout(r, 400));
    const events = [...text.matchAll(/^event: (.+)$/gm)].map(m => m[1]);
    // #465: «Ahora suena» añade su foto al final; scene sigue siendo el último frame heredado.
    assert.deepEqual(events.slice(-2), ['scene', 'nowPlaying'], 'ready de la shell espera a scene: tiene que llegar siempre');
    assert.match(text, /event: scene\ndata: \[\]\n\n/);
  } finally { ws.close(); await close(); }
});

test('scene: un nombre ausente pasa a "" y el orden sigue el índice de Meld, sin capas ni urls', async () => {
  const meldSrv = fakeMeld({
    a: { type: 'scene', index: 2, current: true },
    b: { type: 'scene', name: 'Uno', index: 0, current: true },
    l: { type: 'layer', parent: 'b', name: 'L', index: 0, visible: true, url: 'http://secret' },
    t1: { type: 'track', name: 'Micro', muted: false },
  });
  await new Promise(r => meldSrv.server.listen(0, '127.0.0.1', r));
  const { app, base, call, close } = await start();
  let widget;
  try {
    await call('POST', '/api/meld/connect', { url: `ws://127.0.0.1:${meldSrv.server.address().port}` });
    for (let i = 0; i < 80 && app.meld.status.state !== 'conectado'; i++) await new Promise(r => setTimeout(r, 25));
    widget = await sse(base + '/api/stream?client=widget&scene=1');
    assert.deepEqual(await widget.next('scene', d => d.length > 0), [{ id: 'b', name: 'Uno' }, { id: 'a', name: '' }]);
  } finally {
    widget?.close();
    await close();
    await new Promise(r => meldSrv.server.close(r));
  }
});

async function connectedToFakeMeld() {
  const meldSrv = fakeMeld();
  await new Promise(r => meldSrv.server.listen(0, '127.0.0.1', r));
  const ctx = await start();
  await ctx.call('POST', '/api/meld/connect', { url: `ws://127.0.0.1:${meldSrv.server.address().port}` });
  for (let i = 0; i < 80 && ctx.app.meld.status.state !== 'conectado'; i++) await new Promise(r => setTimeout(r, 25));
  assert.equal(ctx.app.meld.status.state, 'conectado', 'el Meld simulado no conectó');
  return { ...ctx, meldSrv, stop: async () => { await ctx.close(); await new Promise(r => meldSrv.server.close(r)); } };
}

test('sceneSwitch: Antena anuncia la escena destino al ordenar el cambio, antes de que el programa la confirme', async () => {
  const { base, call, stop } = await connectedToFakeMeld();
  const widget = await sse(base + '/api/stream?client=widget&scene=1');
  const legacy = await sse(base + '/api/stream?client=widget');
  try {
    await widget.next('scene', d => d[0]?.id === 's1');
    await call('POST', '/api/meld/scene', { scene: 'pantalla' });   // by name, any case
    assert.deepEqual(await widget.next('sceneSwitch'), { id: 's2', name: 'Pantalla' }, 'solo id y nombre reales de la escena destino');
    assert.deepEqual(await widget.next('scene', d => d[0]?.id === 's2'), [{ id: 's2', name: 'Pantalla' }]);
    const tail = widget.order.filter(e => e === 'sceneSwitch' || e === 'scene').slice(-2);
    assert.deepEqual(tail, ['sceneSwitch', 'scene'], 'el anuncio llega antes que la confirmación del programa');
    await assert.rejects(legacy.next('sceneSwitch', () => true, 300), /no "sceneSwitch"/, 'un widget sin opt-in nunca recibe sceneSwitch');
  } finally { widget.close(); legacy.close(); await stop(); }
});

test('sceneSwitch: una escena que no existe no se anuncia y la orden falla', async () => {
  const { base, raw, stop } = await connectedToFakeMeld();
  const widget = await sse(base + '/api/stream?client=widget&scene=1');
  try {
    await widget.next('scene', d => d[0]?.id === 's1');
    const r = await raw('POST', '/api/meld/scene', { scene: 'No existe' }, { 'Content-Type': 'application/json' });
    assert.equal(r.ok, false);
    assert.match((await r.json()).error, /No encuentro la escena «No existe»/);
    await assert.rejects(widget.next('sceneSwitch', () => true, 300), /no "sceneSwitch"/);
  } finally { widget.close(); await stop(); }
});

test('sceneSwitch: si el programa rechaza el cambio, Antena reenvía las escenas reales al aire', async () => {
  const { app, base, raw, stop } = await connectedToFakeMeld();
  const widget = await sse(base + '/api/stream?client=widget&scene=1');
  try {
    const realCall = app.meld.call.bind(app.meld);
    app.meld.call = async (method, ...args) => {
      if (method === 'showScene') throw new Error('Meld rechazó el cambio');
      return realCall(method, ...args);
    };
    await widget.next('scene', d => d[0]?.id === 's1');
    const r = await raw('POST', '/api/meld/scene', { scene: 'Pantalla' }, { 'Content-Type': 'application/json' });
    assert.equal(r.ok, false);
    assert.deepEqual(await widget.next('sceneSwitch'), { id: 's2', name: 'Pantalla' });
    // Same on-air list as before, sent again on purpose so an overlay that already moved goes back.
    assert.deepEqual(await widget.next('scene'), [{ id: 's1', name: 'Cámara' }]);
  } finally { widget.close(); await stop(); }
});

test('sceneSwitch: an action switch is announced, and re-ordering the on-air scene is announced without a scene event', async () => {
  const { base, call, stop } = await connectedToFakeMeld();
  const widget = await sse(base + '/api/stream?client=widget&scene=1');
  try {
    await widget.next('scene', d => d[0]?.id === 's1');
    await call('POST', '/api/meld/scene', { scene: 'Cámara' });   // already on air
    assert.deepEqual(await widget.next('sceneSwitch'), { id: 's1', name: 'Cámara' });
    await call('POST', '/api/actions/run', { actions: [{ kind: 'scene', scene: 'Pantalla' }] });   // shortcuts, Stream Deck, alerts
    assert.deepEqual(await widget.next('sceneSwitch', d => d.id === 's2'), { id: 's2', name: 'Pantalla' });
    assert.deepEqual(await widget.next('scene', d => d[0]?.id === 's2'), [{ id: 's2', name: 'Pantalla' }]);
    // The re-ordered on-air scene produced no scene event: after the initial one, only Pantalla's.
    const seq = widget.order.filter(e => e === 'sceneSwitch' || e === 'scene');
    assert.deepEqual(seq, ['scene', 'sceneSwitch', 'sceneSwitch', 'scene']);
  } finally { widget.close(); await stop(); }
});
