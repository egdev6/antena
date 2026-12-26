import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { evaluateChrome } from './helpers/chrome-dom.mjs';
import { closeAll, closeChrome, findChrome, openChromePage, waitDom } from './helpers/react-browser.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

const widget = '/widget/nowplaying';
const cover = color => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="${color}"/></svg>`);
const first = {
  source: 'musicbee', state: 'playing', title: 'Señal de madrugada', artist: 'Isla Magnética', album: 'Horas de neón',
  artwork: cover('coral'), trackKey: 'one', updatedAt: '2026-01-01T00:00:00.000Z',
};
const second = { ...first, title: 'Otra órbita', artist: 'Línea de Costa', artwork: cover('navy'), trackKey: 'two' };
const longTrack = { ...first, title: 'Cuando todas las luces del puerto se apagan y quedan solamente las estrellas' };
const blank = state => ({ ...first, state, title: '', artist: '', album: '', artwork: null, trackKey: null });

async function fixture(t, bin) {
  const dataDir = await tempDir('antena-nowplaying-widget-');
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {} });
  t.after(() => closeAll(() => app.viewers.stop(), () => app.meld.stop(), () => app.closeHttp(), () => settleApp(app)));
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = (url, options) => fetch(base + url, { signal: t.signal, ...options });
  const call = async (method, url, body) => {
    const r = await request(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const result = await r.json();
    assert.ok(r.ok, `${method} ${url}: HTTP ${r.status} ${JSON.stringify(result)}`);
    return result;
  };

  // Observe actual stream registration, without replacing the transport or any of its handlers.
  const streams = new EventEmitter();
  const addClient = app.bus.addClient;
  t.mock.method(app.bus, 'addClient', function (...args) {
    const client = addClient.apply(this, args);
    if (client.kind === 'widget') streams.emit('widget');
    return client;
  });
  async function ready(count = 1) {
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(12000)]);
    while ([...app.bus.clients].filter(c => c.kind === 'widget' && !c.closing).length < count) {
      await once(streams, 'widget', { signal });
    }
  }
  async function open(url = widget) {
    const r = await request(url);
    await r.body?.cancel();
    assert.equal(r.status, 200, `GET ${url} should serve the browser source`);
    const { cdp } = await openChromePage(bin, base + url, {
      signal: t.signal, onSpawn: chrome => t.after(() => closeChrome(chrome)),
    });
    await ready();
    return cdp;
  }
  return { base, call, open, ready,
    settings: nowPlaying => call('PUT', '/api/widgets', { nowPlaying }),
    push: data => app.bus.send('nowPlaying', data, ['widget']),
  };
}

const active = (doc = 'document') => `(${doc})?.querySelector('#root .track:not([aria-hidden="true"])')`;
function waitTrack(c, { title, artwork }, doc) {
  const picture = artwork
    ? `image?.getAttribute('src') === ${JSON.stringify(artwork)} && !image.hidden && image.complete && image.naturalWidth > 0`
    : `!image?.getAttribute('src') && getComputedStyle(box.querySelector('.art')).backgroundImage !== 'none'`;
  return waitDom(c, `(() => {
    const box = ${active(doc)};
    if (!box || getComputedStyle(box).opacity !== '1' || box.querySelector('.track-title').textContent !== ${JSON.stringify(title)}) return false;
    const image = box.querySelector('img');
    return ${picture};
  })()`);
}
const textAt = (doc, selector) => `(${doc}).querySelector(${JSON.stringify(selector)}).textContent`;

for (const design of ['card', 'vinyl', 'strip']) {
  test(`${design} renders a pushed title, artist, cover and optional album`, { timeout: 90000 }, async t => {
    const bin = await findChrome();
    if (!bin) return t.skip('sin Chrome local');
    const f = await fixture(t, bin);
    await f.settings({ design, showAlbum: true });
    const c = await f.open();
    f.push(longTrack);
    await waitTrack(c, longTrack);
    const shown = await evaluateChrome(c, `(() => {
      const box = ${active()}, find = selector => box.querySelector(selector);
      const art = find('.art').getBoundingClientRect(), title = find('.track-title'), titleRect = title.getBoundingClientRect();
      const artist = find('.track-artist').getBoundingClientRect(), record = find('.record').getBoundingClientRect();
      return { design: document.querySelector('#root').dataset.design,
        artist: find('.track-artist').textContent, album: find('.track-album').textContent, albumVisible: find('.track-album').getClientRects().length > 0,
        overflow: title.scrollWidth > title.clientWidth, ellipsis: getComputedStyle(title).textOverflow,
        transparent: [document.documentElement, document.body].every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(el).backgroundImage === 'none'),
        below: titleRect.top > art.bottom, side: titleRect.left > art.right, record: record.width > 0,
        sameRow: Math.abs(artist.top - titleRect.top) < titleRect.height / 2 };
    })()`);
    assert.deepEqual(shown, { design, artist: longTrack.artist, album: longTrack.album, albumVisible: true,
      overflow: true, ellipsis: 'ellipsis', transparent: true,
      below: design === 'vinyl', side: design !== 'vinyl', record: design === 'vinyl', sameRow: design === 'strip' });
    await f.settings({ showAlbum: false });
    await waitDom(c, `${active()}.querySelector('.track-album').getClientRects().length === 0`);
    await waitTrack(c, longTrack);
    await f.settings({ showAlbum: true });
    await waitDom(c, `${active()}.querySelector('.track-album').getClientRects().length > 0`);
  });
}

test('strip only cuts the album or title when the text does not fit', { timeout: 90000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local');
  const f = await fixture(t, bin);
  await f.settings({ design: 'strip', showAlbum: true });
  const c = await f.open();
  const longAlbum = 'Canciones para cruzar la ciudad de madrugada sin mirar atrás ni una sola vez hasta que amanezca';
  const cases = [
    { name: 'short album', track: { ...first, trackKey: 'short' }, titleCut: false, metaCut: false },
    { name: 'long album', track: { ...first, album: longAlbum, trackKey: 'album' }, titleCut: false, metaCut: true },
    { name: 'long title', track: { ...longTrack, trackKey: 'title' }, titleCut: true, metaCut: false },
    { name: 'long title and album', track: { ...longTrack, album: longAlbum, trackKey: 'both' }, titleCut: true, metaCut: true },
  ];
  for (const [width, height] of [[1920, 1080], [480, 270]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await waitDom(c, `innerWidth === ${width}`);
    for (const { name, track, titleCut, metaCut } of cases) {
      f.push(track);
      await waitTrack(c, track);
      const shown = await evaluateChrome(c, `document.fonts.ready.then(() => {
        const box = ${active()}, title = box.querySelector('.track-title'), meta = box.querySelector('.track-meta');
        const cut = el => el.scrollWidth > el.clientWidth;
        const edge = box.getBoundingClientRect().right - parseFloat(getComputedStyle(box).paddingRight);
        return { titleCut: cut(title), metaCut: cut(meta), ellipsis: getComputedStyle(meta).textOverflow,
          inside: meta.getBoundingClientRect().right <= edge + 1,
          artist: meta.querySelector('.track-artist').getBoundingClientRect().right <= meta.getBoundingClientRect().right };
      })`);
      assert.deepEqual(shown, { titleCut, metaCut, ellipsis: 'ellipsis', inside: true, artist: true }, `${name} at ${width}px`);
    }
  }
});

test('changing tracks animates the replacement; pause, stop and idle follow playback settings', { timeout: 90000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local');
  const f = await fixture(t, bin);
  const c = await f.open();
  const hidden = `![...document.querySelectorAll('#root .track')].some(box => {
    const style = getComputedStyle(box);
    return box.getClientRects().length && style.visibility === 'visible' && Number(style.opacity) > 0;
  })`;
  await waitDom(c, `!!document.querySelector('#root') && ${hidden}`);
  f.push(first);
  await waitTrack(c, first);
  await evaluateChrome(c, `window.trackMotions = [];
    for (const event of ['animationstart', 'transitionrun']) document.querySelector('#root').addEventListener(event, e => {
      if (e.target.matches('.track')) trackMotions.push(e.target.querySelector('.track-title').textContent);
    });`);
  f.push(second);
  await waitTrack(c, second);
  assert.equal(await evaluateChrome(c, textAt('document', '#root .track:not([aria-hidden="true"]) .track-artist')), second.artist);
  await waitDom(c, `trackMotions.includes(${JSON.stringify(first.title)}) && trackMotions.includes(${JSON.stringify(second.title)})`);

  const noCover = { ...second, title: 'Órbita sin portada', artwork: null, trackKey: 'three' };
  f.push(noCover);
  await waitTrack(c, noCover);
  const label = textAt(active(), '.kick');
  assert.equal(await evaluateChrome(c, label), 'Ahora suena');
  const paused = { ...noCover, state: 'paused' };
  f.push(paused);
  await waitDom(c, hidden);
  await f.settings({ hidePaused: false });
  await waitTrack(c, paused);
  assert.equal(await evaluateChrome(c, label), 'En pausa');
  f.push(noCover);
  await waitDom(c, `${label} === 'Ahora suena'`);
  f.push(blank('stopped'));
  await waitDom(c, hidden);
  f.push(first);
  await waitTrack(c, first);
  f.push(blank('idle'));
  await waitDom(c, hidden);
});

test('demo honours design and scale query overrides and live CSS; layout is not a query alias', { timeout: 90000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local');
  const f = await fixture(t, bin);
  await f.settings({ design: 'card', css: 'p { color: rgb(1, 2, 3); font-size: 34px }' });
  const c = await f.open(widget + '?demo&design=vinyl&scale=0.75');
  const sample = { title: 'Señal de madrugada', artwork: null };
  await waitTrack(c, sample);
  const titleStyle = `getComputedStyle(${active()}.querySelector('.track-title'))`;
  await waitDom(c, `${titleStyle}.color === 'rgb(1, 2, 3)'`);
  assert.deepEqual(await evaluateChrome(c, `(() => {
    const root = document.querySelector('#root');
    return [root.dataset.design, ${titleStyle}.fontSize, root.getBoundingClientRect().width / root.offsetWidth,
      ${active()}.querySelector('.track-artist').textContent, ${active()}.querySelector('.track-album').textContent];
  })()`), ['vinyl', '34px', 0.75, 'Isla Magnética', 'Horas de neón']);

  f.push(second);
  await f.settings({ design: 'strip', css: '' });
  await waitDom(c, `${titleStyle}.color !== 'rgb(1, 2, 3)'`);
  assert.equal(await evaluateChrome(c, "document.querySelector('#root').dataset.design"), 'vinyl');
  await waitTrack(c, sample);

  const query = '?demo&design=invalid&layout=vinyl';
  await c.send('Page.navigate', { url: f.base + widget + query });
  await waitDom(c, `location.search === ${JSON.stringify(query)} && document.querySelector('#root')?.dataset.design === 'strip'`);
  await waitTrack(c, sample);
});

test('a nowplaying slot accepts design, fills its iframe and rejects layout without changing the slot', { timeout: 90000 }, async t => {
  const bin = await findChrome();
  if (!bin) return t.skip('sin Chrome local');
  const f = await fixture(t, bin);
  await f.settings({ design: 'card', css: '.root{position:absolute;top:17px;left:23px;width:460px;height:68px}' });
  const slot = { widget: 'nowplaying', params: { design: 'strip' }, rect: [64, 80, 848, 64] };
  const { overlay } = await f.call('POST', '/api/custom-overlays', { name: 'Ahora suena en slot', js: `
    console.warn = message => parent.postMessage({testWarning: String(message)}, '*');
    addEventListener('message', e => { if (e.source === parent && e.data?.testSlot) antena.slots.place({ music: e.data.testSlot }); });
    antena.ready.then(() => antena.slots.place({ music: ${JSON.stringify(slot)} }));
  ` });
  const c = await f.open('/custom/' + overlay.id);
  const frame = `document.querySelector('iframe[title="Widget: music"]')`;
  const doc = `${frame}?.contentDocument`;
  await waitDom(c, `!!${frame}`);
  assert.equal(await evaluateChrome(c, `${frame}.getAttribute('src')`), widget + '?design=strip&slot=1');
  await f.ready(2);
  f.push(first);
  await waitTrack(c, first, doc);
  const info = `(() => {
    const iframe = ${frame}, d = iframe.contentDocument, root = d.querySelector('#root');
    const rect = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
    return { slots: document.querySelectorAll('iframe.widget-slot').length, url: iframe.getAttribute('src'),
      frame: rect(iframe), root: rect(root), design: root.dataset.design, slot: d.body.classList.contains('slot'),
      title: root.querySelector('.track-title').textContent };
  })()`;
  const before = await evaluateChrome(c, info);
  assert.deepEqual(before, { slots: 1, url: widget + '?design=strip&slot=1', frame: slot.rect,
    root: [0, 0, 848, 64], design: 'strip', slot: true, title: first.title });
  const invalid = { ...slot, params: { layout: 'column' }, rect: [0, 0, 240, 120] };
  const warning = await evaluateChrome(c, `new Promise(resolve => {
    const sandbox = document.querySelector('#frame').contentWindow;
    const onWarning = e => {
      if (e.source !== sandbox || !e.data?.testWarning) return;
      removeEventListener('message', onWarning); resolve(e.data.testWarning);
    };
    addEventListener('message', onWarning);
    sandbox.postMessage({testSlot: ${JSON.stringify(invalid)}}, '*');
  })`, { timeoutMs: 8000 });
  assert.equal(warning, 'Slots: petición no válida');
  assert.deepEqual(await evaluateChrome(c, info), before);
});
