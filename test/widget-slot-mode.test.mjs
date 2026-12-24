import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { aborted } from 'node:util';
import { createApp } from '../src/server.mjs';
import { closeAll, closeChrome, findChrome, openChromePage, waitDom } from './helpers/react-browser.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';

test('embedded alert and interview audio follows simulated page visibility', { timeout: 60000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local');
  const dataDir = await mkdtemp(path.join(tmpdir(), 'antena-slot-audio-'));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), log: () => {} });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (url, body) => { const r = await fetch(base + url, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}); assert.equal(r.ok, true); return r.json(); };
  let chrome;
  try {
    const pack = {version:1,id:'sound',title:'Sound',guest:{name:'Ana'},rounds:[{id:'r',title:'R',items:[
      {id:'video',question:'Video?',aprobado:true,media:{type:'video',file:'test.mp4'}},
      {id:'youtube',question:'YouTube?',aprobado:true,media:{type:'youtube',url:'https://www.youtube.com/watch?v=slotTest_97'}}
    ]}]};
    await post('/api/interviews/import', pack);
    const overlay = (await post('/api/custom-overlays', {name:'Audio',js:`antena.slots.place({
      alerts:{widget:'alerts',fit:'canvas',rect:[0,0,100,100]},
      interview:{widget:'interview',fit:'canvas',rect:[0,0,100,100]}
    },{duration:0})`})).overlay;
    const { promise: overlayReady, resolve: onOverlayReady } = Promise.withResolvers();
    const { addClient } = app.bus;
    t.mock.method(app.bus, 'addClient', function (res, kind, options) {
      const client = addClient.call(this, res, kind, options);
      if (kind === 'overlay') onOverlayReady();
      return client;
    });

    chrome = await openChromePage(bin, 'about:blank');
    const c = chrome.cdp;
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const pathname = location.pathname;
      if (pathname !== '/overlay' && pathname !== '/widget/interview') return;
      // Keep the simulated visibility in the shell so the next slot document sees it too.
      const hidden = top.__slotHidden ??= {};
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden[pathname] === true });
      if (pathname !== '/overlay') return;
      window.__spoken = window.__cancelled = window.__sayDispatched = 0;
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
        getVoices: () => [], speak: () => window.__spoken++, cancel: () => window.__cancelled++,
      } });
      // Acknowledge the stream event after the handler has run, even when it did not speak.
      const dispatch = EventTarget.prototype.dispatchEvent;
      EventTarget.prototype.dispatchEvent = function (event) {
        const result = dispatch.call(this, event);
        if (event.type === 'say') window.__sayDispatched++;
        return result;
      };
    })()` });
    const nav = await c.send('Page.navigate', { url: base + '/custom/' + overlay.id });
    assert.ok(!nav.errorText, `navigation: ${nav.errorText}`);
    const a = `document.querySelector('iframe[src^="/overlay"]')?.contentWindow`;
    const i = `document.querySelector('iframe[src^="/widget/interview"]')?.contentWindow`;
    const overlayDoc = `${a}?.location.pathname === '/overlay'`;
    const interviewDoc = `${i}?.location.pathname === '/widget/interview'`;
    const youtubeSelected = `${i}.document.getElementById('text')?.textContent === 'YouTube?'`;
    const withSlotDiagnostic = async work => {
      try { return await work(); }
      catch (error) {
        const slots = await evaluateChrome(c, `({
          overlay: { pathname: ${a}?.location.pathname ?? null, spokenType: typeof ${a}?.__spoken },
          interview: { pathname: ${i}?.location.pathname ?? null },
        })`, { timeoutMs: 1000 }).catch(() => ({ unavailable: true }));
        error.diagnostic = { ...error.diagnostic, slots };
        error.message += `; iframes: ${JSON.stringify(slots)}`;
        throw error;
      }
    };
    const wait = expression => withSlotDiagnostic(() => waitDom(c, expression));
    const setHidden = (hidden, paths = ['/overlay', '/widget/interview']) => evaluateChrome(c, `
      for (const pathname of ${JSON.stringify(paths)}) {
        window.__slotHidden[pathname] = ${hidden};
        const w = pathname === '/overlay' ? ${a} : ${i};
        if (w?.location.pathname === pathname) w.document.dispatchEvent(new w.Event('visibilitychange'));
      }
    `);

    await wait(`${overlayDoc} && ${interviewDoc} && typeof ${a}.__spoken === 'number'`);
    await post('/api/interviews/select', {id:'sound',itemId:'video'});
    // Rendering the selected video also proves the interview widget received its stream state.
    await wait(`${interviewDoc} && !!${i}.document.querySelector('video.fg')`);
    assert.equal(await evaluateChrome(c, `${i}.document.querySelector('video.fg').muted`), false);
    // A loaded document is not a registered client, and the bus does not replay `say`.
    const readinessDeadline = AbortSignal.any([t.signal, AbortSignal.timeout(9000)]);
    await withSlotDiagnostic(() => Promise.race([
      overlayReady,
      aborted(readinessDeadline, app.bus).then(() => { throw new Error('timeout waiting for overlay stream registration'); }),
    ]));
    app.bus.send('say', {text:'visible'}, ['overlay']);
    await wait(`${a}.__spoken === 1`);
    await setHidden(true);
    await wait(`${interviewDoc} && ${i}.document.querySelector('video.fg')?.muted === true`);
    assert.equal(await evaluateChrome(c, `${a}.__cancelled`), 1);
    app.bus.send('say', {text:'hidden'}, ['overlay']);
    await wait(`${a}.__sayDispatched === 2`);
    assert.equal(await evaluateChrome(c, `${a}.__spoken`), 1);
    await post('/api/interviews/select', {id:'sound',itemId:'youtube'});
    await wait(`${interviewDoc} && ${youtubeSelected}`);
    assert.equal(await evaluateChrome(c, `!!${i}.document.querySelector('#full iframe')`), false);
    await setHidden(false);
    await wait(`${interviewDoc} && !!${i}.document.querySelector('#full iframe')`);
    app.bus.send('say', {text:'visible again'}, ['overlay']);
    await wait(`${a}.__spoken === 2`);
    await setHidden(true, ['/widget/interview']);
    await wait(`${interviewDoc} && ${youtubeSelected} && !${i}.document.querySelector('#full iframe')`);
  } finally {
    await closeAll(() => chrome && closeChrome(chrome), () => {app.viewers.stop(); app.meld.stop(); app.server.closeAllConnections(); app.server.close();});
  }
});

test('slot=1 fills the iframe over user root positioning; ordinary widget positioning is unchanged', { timeout: 60000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local');
  const dataDir = await mkdtemp(path.join(tmpdir(), 'antena-slot-mode-'));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), log: () => {} });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let chrome;
  try {
    chrome = await openChromePage(bin, base + '/widget/chat?slot=1');
    await waitDom(chrome.cdp, "document.body.classList.contains('slot') && !!document.querySelector('.root') && getComputedStyle(document.querySelector('.root')).boxSizing === 'border-box'");
    const evaluate = () => evaluateChrome(chrome.cdp, `(() => {
      const style = document.createElement('style'); style.textContent = '.root{position:absolute;top:42px;left:37px;width:200px;height:100px;color:rgb(1,2,3)}'; document.head.append(style);
      const r = document.querySelector('.root').getBoundingClientRect();
      return { x:r.x, y:r.y, width:r.width, height:r.height, viewport:[innerWidth,innerHeight], color:getComputedStyle(document.querySelector('.root')).color, slot:document.body.classList.contains('slot') };
    })()`);
    const slotted = await evaluate();
    assert.deepEqual([slotted.x, slotted.y, slotted.width, slotted.height], [0, 0, ...slotted.viewport]);
    assert.equal(slotted.color, 'rgb(1, 2, 3)');
    assert.equal(slotted.slot, true);
    await chrome.cdp.send('Page.navigate', { url: base + '/widget/chat' });
    await waitDom(chrome.cdp, "location.pathname === '/widget/chat' && !location.search && !!document.querySelector('.root') && getComputedStyle(document.querySelector('.root')).boxSizing === 'border-box'");
    const normal = await evaluate();
    assert.deepEqual([normal.x, normal.y, normal.width, normal.height], [37, 42, 200, 100]);
    assert.equal(normal.color, 'rgb(1, 2, 3)');
    assert.equal(normal.slot, false);
  } finally {
    await closeAll(() => chrome && closeChrome(chrome), () => { app.viewers.stop(); app.meld.stop(); app.server.closeAllConnections(); app.server.close(); });
  }
});
