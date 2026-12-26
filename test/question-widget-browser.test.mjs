// The Question widget header: neither the label nor the queue counter may break into two lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { closeAll, closeChrome, findChrome, openChromePage, waitDom } from './helpers/react-browser.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

const HEADER = `(() => {
  const label = document.querySelector('.head .kick'), count = document.getElementById('count'), head = document.querySelector('.head');
  const lines = el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size; };
  const middle = el => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
  return {
    label: lines(label), count: count.hidden ? null : lines(count), overflows: head.scrollWidth > head.clientWidth,
    sameRow: count.hidden ? null : Math.abs(middle(label) - middle(count)) < 4,
  };
})()`;

test('question widget header keeps the label and the queue counter whole at any width', { timeout: 60000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('no local Chrome; set CHROME_PATH to run the browser test');
  const dataDir = await tempDir('antena-question-');
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {} });
  let chrome;
  t.after(() => closeAll(() => chrome && closeChrome(chrome), () => {
    app.timers.stop(); app.viewers.stop(); app.meld.stop(); app.server.closeAllConnections();
  }, () => new Promise(r => app.server.close(r)), () => settleApp(app), () => rm(dataDir, { recursive: true, force: true })));
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const api = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.ok, true, `${method} ${url} -> ${res.status}`);
    return res.json();
  };
  const ask = (user, text) => api('POST', '/api/chat/simulate', { user, platform: 'twitch', text: `!pregunta ${text}` });
  await api('PUT', '/api/interactive/config', { questions: { confirmInChat: false } });
  await ask('Demo uno', '¿Cómo eliges qué enseñar primero?');
  await api('POST', '/api/questions/show', {});

  chrome = await openChromePage(bin, `${base}/widget/question`);
  const header = async width => {
    await chrome.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 620, deviceScaleFactor: 1, mobile: false });
    await waitDom(chrome.cdp, `innerWidth === ${width}`);
    return evaluateChrome(chrome.cdp, HEADER);
  };
  await waitDom(chrome.cdp, `document.getElementById('q').classList.contains('on')`);
  for (const width of [520, 1920]) {
    assert.deepEqual(await header(width), { label: 1, count: null, overflows: false, sameRow: null }, `${width} px, no queue`);
  }

  await ask('Demo dos', '¿Qué micro usas para el directo?');
  await waitDom(chrome.cdp, `document.getElementById('count').textContent === '1 en cola'`);
  const { sameRow, ...narrow } = await header(520); // the row depends on the installed font; whole lines do not
  assert.equal(typeof sameRow, 'boolean');
  assert.deepEqual(narrow, { label: 1, count: 1, overflows: false }, '520 px, one question waiting');
  assert.deepEqual(await header(1920), { label: 1, count: 1, overflows: false, sameRow: true }, '1920 px, one question waiting');
  const tiny = await header(360);
  assert.deepEqual([tiny.count, tiny.overflows], [1, false], '360 px, one question waiting');
});
