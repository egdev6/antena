// #440: se compila el dock candidato en un destino temporal y solo se usa Meld simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildInto } from '../scripts/perf.mjs';
import { createApp } from '../src/server.mjs';
import { fakeMeldRecording } from './helpers/fake-meld-recording.mjs';
import { findChrome, openChromePage, closeChrome, waitDom, clickWhen, buttonByText } from './helpers/react-browser.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = server => '127.0.0.1:' + server.address().port;
const card = `document.querySelector('[aria-label="Grabación de vídeo"]')`;
const dialog = `document.querySelector('dialog[open]')`;
const start = buttonByText('Grabar vídeo'), stop = buttonByText('Detener grabación');

test('S9: Grabar vídeo pide confirmación, no emite, espera el estado real y se desactiva en directo', { timeout: 60000 }, async t => {
  const bin = await findChrome();
  if (!bin) { t.skip('sin Chrome local; define CHROME_PATH'); return; }
  const root = await mkdtemp(path.join(tmpdir(), 'antena-dock-video-'));
  const dist = path.join(root, 'dist'), fake = fakeMeldRecording();
  let app, chrome;
  t.after(async () => {
    try {
      if (chrome) await closeChrome(chrome);
      if (app) { await app.drainAutoSession(); await app.session.flush(); app.meld.stop(); await app.closeHttp(); }
      if (fake.server.listening) await new Promise(resolve => fake.server.close(resolve));
    } finally { await rm(root, { force: true, recursive: true }); }
  });
  await buildInto(dist);
  await listen(fake.server);
  app = await createApp({ dataDir: path.join(root, 'data'), mediaDir: path.join(root, 'media'), appDist: dist, push: {}, log: () => {} });
  await listen(app.server);
  const base = 'http://' + url(app.server);
  const api = async (route, body) => {
    const response = await fetch(base + route, { signal: AbortSignal.timeout(5000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const confirmed = async () => {
    while (!app.meld.connected) await once(app.meld, 'status', { signal: AbortSignal.timeout(5000) });
  };
  await api('/api/program/connect', { url: 'ws://' + url(fake.server) }); await confirmed();
  await api('/api/config/set', { path: 'program.autoSession', value: false });
  const timeline = await api('/api/timeline/v1');
  chrome = await openChromePage(bin, 'about:blank');
  await chrome.cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 780, deviceScaleFactor: 1, mobile: false });
  await chrome.cdp.send('Page.navigate', { url: base + '/dock' });
  const wait = expr => waitDom(chrome.cdp, expr, { timeoutMs: 12000 });
  const dom = expr => evaluateChrome(chrome.cdp, expr, { timeoutMs: 12000 });
  const click = expr => clickWhen(chrome.cdp, expr);
  const calls = () => fake.state.calls.filter(c => c[0] === 12).map(c => c[1]);

  await wait(`!!${card} && !!(${start}) && !(${start}).disabled`);
  await click(start); await wait(`!!${dialog}`);
  assert.match(await dom(`${dialog}.textContent`), /sin emitir/i);
  assert.equal(await dom('document.activeElement?.textContent.trim()'), 'Cancelar');
  await click(`${dialog}.querySelector('[data-cancel-video]')`);
  await wait(`!${dialog}`);
  assert.deepEqual(calls(), []);
  assert.equal(await dom('document.activeElement?.textContent.trim()'), 'Grabar vídeo');

  await click(start); await click(`${dialog}.querySelector('[data-confirm-video]')`);
  await wait(`${card}.textContent.includes('Iniciando grabación…')`);
  // Barrera en el mismo WebSocket para ver exactamente los comandos anteriores.
  await api('/api/meld/call', { method: 'registerTrackObserver', args: ['dock-video-test', 'synthetic'] });
  assert.deepEqual(calls(), ['meld.startRecordingAction']);
  assert.deepEqual(await api('/api/teleprompter/takes'), { takes: [] });
  fake.report({ recording: true });
  await wait(`${card}.textContent.includes('Grabando vídeo') && !!(${stop})`);
  assert.equal((await api('/api/status')).meld.streaming, false);
  assert.equal((await api('/api/teleprompter/takes')).takes.length, 1);
  await click(stop); await click(`${dialog}.querySelector('[data-confirm-video]')`);
  await wait(`${card}.textContent.includes('Deteniendo grabación…')`);
  await api('/api/meld/call', { method: 'registerTrackObserver', args: ['dock-video-test', 'synthetic'] });
  assert.deepEqual(calls(), ['meld.startRecordingAction', 'meld.stopRecordingAction']);
  fake.report({ recording: false });
  await wait(`!!(${start}) && !(${start}).disabled`);
  assert.ok((await api('/api/teleprompter/takes')).takes[0].endedAt);
  assert.deepEqual(await api('/api/timeline/v1'), timeline);

  await click(start); await wait(`!!${dialog}`);
  fake.report({ streaming: true });
  await wait(`${dialog}?.querySelector('[data-confirm-video]')?.disabled`);
  await click(`${dialog}.querySelector('[data-cancel-video]')`);
  await wait(`(${start})?.disabled && ${card}.textContent.includes('en directo')`);
  assert.equal(await dom(`!!(${buttonByText('Terminar directo')})`), true);
  assert.deepEqual(calls(), ['meld.startRecordingAction', 'meld.stopRecordingAction']);
});
