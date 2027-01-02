// The panel's teleprompter view follows a timed pause: status, block and the time that is left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { closeAll, closeChrome, openChromePage, skipIfNoBrowserOrUi, waitDom } from './helpers/react-browser.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

test('teleprompter panel: a timed pause shows its status, keeps its block and counts in the time left', { timeout: 90000 }, async t => {
  const bin = await skipIfNoBrowserOrUi(t);
  if (!bin) return;
  const dataDir = await tempDir('antena-tp-panel-');
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {} });
  let chrome;
  t.after(() => closeAll(() => chrome && closeChrome(chrome), () => {
    app.teleprompter.stop(); app.timers.stop(); app.viewers.stop(); app.meld.stop(); app.server.closeAllConnections();
  }, () => new Promise(r => app.server.close(r)), () => settleApp(app), () => rm(dataDir, { recursive: true, force: true })));
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.ok, true, `${method} ${url} -> ${res.status}`);
  };
  const control = (action, arg) => call('POST', '/api/teleprompter/control', { action, arg });
  await call('PUT', '/api/config', { panel: { onboardingDone: true } });
  await call('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 0 });
  await call('POST', '/api/teleprompter/scripts', { title: 'Pausas', blocks: [
    { title: 'Uno', text: 'uno dos [CALLA 40 s: suena el timbre]' }, { title: 'Dos', text: 'tres cuatro cinco' },
  ] });
  chrome = await openChromePage(bin, `${base}/#/teleprompter`);
  const shown = text => waitDom(chrome.cdp, `document.querySelector('main')?.textContent.includes(${JSON.stringify(text)})`, { timeoutMs: 12000 });
  await shown('0:45 a 60 palabras/min');          // five words and a 40 s pause
  await shown('2 palabras · 0:42');
  await shown('Bloque 1 de 2 · quedan 0:45');
  await control('play');
  await waitDom(chrome.cdp, `/Pausa · sigue en (40|39|38)/.test(document.querySelector('main').textContent)`, { timeoutMs: 12000 });
  assert.match(await evaluateChrome(chrome.cdp, `document.querySelector('.tp-left').textContent`), /^Bloque 1 de 2 · quedan 0:4[0-3]$/);
  await control('toggle');
  await shown('Pausa en espera');
  await shown('Bloque 1 de 2 · quedan 0:03');     // held with no limit: only the words are left
  await control('toggle');
  await shown('Bloque 2 de 2');
  // stopped at a plain note just before the pause that closes the first block: still the first block
  await call('PUT', '/api/teleprompter/settings', { pauseAtNotes: true });
  await call('POST', '/api/teleprompter/scripts', { title: 'Frontera', blocks: [
    { title: 'Uno', text: 'uno [nota] [CALLA 30 s]' }, { title: 'Dos', text: 'dos' }] });
  await control('play');
  await waitDom(chrome.cdp, `document.querySelector('main').textContent.includes('Parado') && /^Bloque \\d de 2 · quedan 0:31$/.test(document.querySelector('.tp-left').textContent)`, { timeoutMs: 12000 });
  assert.equal(await evaluateChrome(chrome.cdp, `document.querySelector('.tp-left').textContent`), 'Bloque 1 de 2 · quedan 0:31');
  // a free slot has its own status, and its button says what it does
  await call('POST', '/api/teleprompter/scripts', { title: 'Libre', blocks: [{ title: 'Uno', text: '[LIBRE: cuenta la feria] uno' }] });
  await control('play');
  await shown('Hueco libre');
  await shown('Seguir');
  await shown('1.5 s antes');
});
