import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { json } from 'node:stream/consumers';
import { setImmediate } from 'node:timers/promises';
import { createApp } from '../src/server.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

const MBXHUB = 'http://127.0.0.1:8080';
const ARTWORK = '/api/nowplaying/artwork';
const VISUAL_DEFAULTS = { design: 'card', showAlbum: true, hidePaused: true, css: '' };
const URL_ERROR = 'nowPlaying.mbxhubUrl: se esperaba una URL http:// o https:// de loopback o de una dirección IP privada de la LAN, sin credenciales, consulta ni fragmento';
const NO_ARTWORK = { error: 'No hay portada disponible' };
const status = (source, state = 'idle', error = null, account = null) => ({ source, state, error, account });
const blank = (source, state = 'idle') => ({ source, state, title: '', artist: '', album: '', artwork: null, trackKey: null });
const track = (source, state, title, artist, album, trackKey, artwork = null) => ({ source, state, title, artist, album, artwork, trackKey });

function assertPlayback(payload, expected) {
  assert.equal(new Date(payload.updatedAt).toISOString(), payload.updatedAt);
  assert.deepEqual(payload, { ...expected, updatedAt: payload.updatedAt });
}

// Synthetic MBXHub fixtures, not a capture of the unverified real API: assume it may
// send flat Tag*/PlayState fields, or nested current-track tags with a file path instead of an ID.
const tags = { TagTitle: ' Tema A ', TagArtist: 'Artista', TagAlbum: 'Disco', PlayState: 'Playing', TrackId: 'mb#a' };
const second = { is_playing: true, current_track: { Title: 'Tema B', ArtistName: 'Otra artista', AlbumTitle: 'Disco B', FilePath: 'C:\\Music\\Tema B.flac' } };
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const jpeg = Uint8Array.of(255, 216, 255, 217);

function fakeTimers() {
  let tick = 0;
  const pending = new Map();
  return {
    pending,
    setTimeout(fn, ms) { const id = Symbol(); pending.set(id, { fn, at: tick + ms }); return id; },
    clearTimeout(id) { pending.delete(id); },
    async next() {
      assert.equal(pending.size, 1, 'there must be exactly one pending poll or request deadline');
      const [[id, { fn, at }]] = pending;
      const delay = at - tick;
      pending.delete(id); tick = at; fn();
      await setImmediate();
      return delay;
    },
  };
}

async function fixture(t, respond = () => { throw Error('unexpected MBXHub call'); }) {
  const dataDir = await tempDir('antena-now-playing-');
  const timers = fakeTimers(), requests = [];
  const nowPlayingFetch = async (url, options) => {
    requests.push({ url: String(url), ...options });
    return respond(String(url), options);
  };
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {}, nowPlayingFetch, nowPlayingTimers: timers });
  t.after(async () => { await app.closeHttp(); await settleApp(app); });
  await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = (url, options) => fetch(base + url, { signal: AbortSignal.timeout(5000), ...options });
  const call = async (method, url, body) => {
    const response = await request(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const get = async url => { const result = await call('GET', url); assert.equal(result.status, 200); return result.body; };
  const save = async body => { const result = await call('PUT', '/api/config', body); assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body.config; };
  const set = (path, value) => call('POST', '/api/config/set', { path, value });
  async function stream(client) {
    const controller = new AbortController();
    const close = () => controller.abort();
    t.after(close);
    const response = await request(`/api/stream?client=${client}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    const reader = response.body.getReader(), decoder = new TextDecoder(), seen = [];
    let buffer = '';
    return { close, seen, async next(event, predicate = () => true) {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end === -1) {
          const { value, done } = await reader.read();
          assert.equal(done, false, `stream ended before ${event}`);
          buffer += decoder.decode(value, { stream: true });
          continue;
        }
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const name = /^event: (.+)$/m.exec(frame)?.[1];
        if (!name) continue;
        const data = JSON.parse(/^data: (.+)$/m.exec(frame)[1]);
        seen.push(name);
        if (name === event && predicate(data)) return data;
      }
    } };
  }
  return { app, base, timers, requests, request, call, get, save, set, stream };
}

async function assertRejectedUnchanged(f, run, error) {
  const before = await f.get('/api/config');
  const { persistence } = await f.get('/api/status');
  assert.deepEqual(await run(), { status: 400, body: { error } });
  assert.deepEqual(await f.get('/api/config'), before);
  assert.deepEqual((await f.get('/api/status')).persistence, persistence);
}

async function assertArtwork(f, url, bytes, contentType) {
  const response = await f.request(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), contentType);
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
}

test('nowplaying is listed, has S8 config/status defaults and does not poll while off', async t => {
  const f = await fixture(t);
  const { config, widgetNames, status: stateStatus } = await f.get('/api/state');
  assert.ok(widgetNames.includes('nowplaying'));
  assert.deepEqual(config.nowPlaying, { source: 'off', mbxhubUrl: MBXHUB });
  assert.deepEqual(config.spotify, { clientId: '' });
  assert.deepEqual(config.widgets.nowPlaying, VISUAL_DEFAULTS);
  assert.deepEqual((await f.get('/api/widgets')).widgets.nowPlaying, VISUAL_DEFAULTS);
  assert.deepEqual(stateStatus.nowPlaying, status('off'));
  assert.deepEqual((await f.get('/api/status')).nowPlaying, status('off'));
  assert.deepEqual(await f.call('GET', ARTWORK), { status: 404, body: NO_ARTWORK });
  assert.deepEqual(f.requests, []);
  assert.equal(f.timers.pending.size, 0);
});

test('MBXHub config accepts loopback and private LAN literals only, rejecting bad changes atomically', async t => {
  const f = await fixture(t);
  const accepted = ['http://localhost:8080', 'https://127.0.0.2:8080', 'http://10.0.0.2', 'http://172.16.0.1', 'http://172.31.0.1',
    'http://192.168.1.23:8080/relay', 'http://[::1]:8080', 'https://[fd12::2]', 'http://[::ffff:192.168.1.23]:8080',
    'http://[fc00::1]', 'http://[FDFF::1]', 'http://[::ffff:127.0.0.1]'];
  for (const mbxhubUrl of accepted) {
    const config = await f.save({ nowPlaying: { mbxhubUrl } });
    assert.deepEqual(config.nowPlaying, { source: 'off', mbxhubUrl });
  }
  const rejected = ['ftp://127.0.0.1:8080', 'http://localhost.example.com', 'https://203.0.113.1', 'http://172.32.0.1',
    'http://169.254.169.254', 'http://[2001:db8::1]', 'http://[::ffff:203.0.113.1]', 'http://name:password@192.168.0.1',
    'http://127.0.0.1?query', 'http://127.0.0.1#fragment', 'http://[fbff::1]', 'http://[fe00::1]', '', null];
  for (const value of rejected) await assertRejectedUnchanged(f, () => f.set('nowPlaying.mbxhubUrl', value), URL_ERROR);
  await assertRejectedUnchanged(f, () => f.call('PUT', '/api/config', { nowPlaying: { source: 'musicbee', mbxhubUrl: 'https://example.com' } }), URL_ERROR);
  await assertRejectedUnchanged(f, () => f.set('nowPlaying.mbxhubUrl.host', 'example.com'), 'nowPlaying.mbxhubUrl.host: nowPlaying.mbxhubUrl no admite subcampos');
  await assertRejectedUnchanged(f, () => f.call('PUT', '/api/config', { nowPlaying: { source: 'youtube' } }), 'nowPlaying.source: se esperaba uno de: off, musicbee, spotify');
  await assertRejectedUnchanged(f, () => f.set('spotify.clientId', 7), 'spotify.clientId: se esperaba un texto');
  assert.deepEqual(await f.set('nowPlaying', { source: 'off' }), { status: 200, body: { path: 'nowPlaying', value: { source: 'off', mbxhubUrl: MBXHUB } } });
  assert.deepEqual(f.requests, []);
  assert.equal(f.timers.pending.size, 0);
});

for (const host of ['fc::1', 'fda::1']) {
  test(`MBXHub rejects [${host}] as non-ULA without saving or starting a poll`, async t => {
    const f = await fixture(t);
    await assertRejectedUnchanged(f, () => f.call('PUT', '/api/config', {
      nowPlaying: { source: 'musicbee', mbxhubUrl: `http://[${host}]:8080` },
    }), URL_ERROR);
    assert.deepEqual(f.requests, []);
    assert.equal(f.timers.pending.size, 0);
  });
}

test('visual options validate through widgets and generic config without affecting existing widget settings', async t => {
  const f = await fixture(t);
  const put = value => f.call('PUT', '/api/widgets', { nowPlaying: value });
  await assertRejectedUnchanged(f, () => put({ design: 'layout' }), 'widgets.nowPlaying.design: se esperaba uno de: card, vinyl, strip');
  await assertRejectedUnchanged(f, () => put({ hidePaused: null }), 'widgets.nowPlaying.hidePaused: se esperaba true o false');
  await assertRejectedUnchanged(f, () => put(null), 'widgets.nowPlaying: se esperaba un objeto');
  await assertRejectedUnchanged(f, () => f.set('widgets.nowPlaying.showAlbum', 'false'), 'widgets.nowPlaying.showAlbum: se esperaba true o false');
  await assertRejectedUnchanged(f, () => f.call('PUT', '/api/config', { widgets: { nowPlaying: { css: 8 } } }), 'widgets.nowPlaying.css: se esperaba un texto');
  const vinyl = { design: 'vinyl', showAlbum: false, hidePaused: false, css: '.cover{opacity:.9}' };
  const saved = await f.call('PUT', '/api/widgets', { nowPlaying: vinyl, viewers: { showPeak: true } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.widgets.nowPlaying, vinyl);
  assert.deepEqual(saved.body.widgets.viewers, { platforms: ['twitch', 'youtube'], showTotal: true, showPeak: true, css: '' });
  assert.deepEqual((await f.get('/api/widgets')).widgets.nowPlaying, vinyl);
  const strip = await put({ design: 'strip' });
  assert.equal(strip.status, 200);
  assert.deepEqual(strip.body.widgets.nowPlaying, { ...vinyl, design: 'strip' });
  assert.deepEqual((await f.get('/api/config')).widgets.nowPlaying, strip.body.widgets.nowPlaying);
  assert.deepEqual(f.requests, []);
});

test('MusicBee sends widget-only S8 snapshots and updates, fetching a cover once per track change', async t => {
  let sample = tags, image = png, type = 'image/png';
  const f = await fixture(t, url => url.endsWith('/artwork') ? new Response(image, { headers: { 'content-type': type } }) : Response.json(sample));
  const widget = await f.stream('widget'), panel = await f.stream('panel');
  assertPlayback(await widget.next('nowPlaying'), blank('off'));
  assert.deepEqual((await panel.next('status')).nowPlaying, status('off'));
  await f.save({ nowPlaying: { source: 'musicbee' } });
  const a = await widget.next('nowPlaying', p => p.state === 'playing');
  assertPlayback(a, track('musicbee', 'playing', 'Tema A', 'Artista', 'Disco', 'mb#a', `${ARTWORK}?v=mb%23a`));
  assert.deepEqual((await panel.next('status', s => s.nowPlaying?.state === 'playing')).nowPlaying, status('musicbee', 'playing'));
  assert.ok(!panel.seen.includes('nowPlaying'));
  await assertArtwork(f, a.artwork, png, 'image/png');
  const foreign = await f.request(ARTWORK, { headers: { origin: 'https://example.com', 'sec-fetch-site': 'cross-site' } });
  assert.equal(foreign.status, 403);
  assert.deepEqual(await foreign.json(), { error: 'Origen no permitido' });
  // Fetch supplies its own Host; node:http lets us keep the socket on loopback with a foreign Host header.
  const invalidHost = await new Promise((resolve, reject) => {
    http.get(`${f.base}${ARTWORK}`, { headers: { host: 'music.invalid' }, signal: AbortSignal.timeout(5000) }, resolve).once('error', reject);
  });
  assert.equal(invalidHost.statusCode, 403);
  assert.deepEqual(await json(invalidHost), { error: 'Host no permitido: usa localhost, 127.0.0.1 o la IP del panel.' });

  await f.timers.next();
  const reconnected = await f.stream('widget');
  assert.deepEqual(await reconnected.next('nowPlaying'), a, 'polling unchanged does not advance updatedAt');
  reconnected.close();
  sample = { ...tags, PlayState: 'Paused' };
  await f.timers.next();
  assertPlayback(await widget.next('nowPlaying'), track('musicbee', 'paused', 'Tema A', 'Artista', 'Disco', 'mb#a', a.artwork));
  assert.equal(f.requests.filter(r => r.url.endsWith('/artwork')).length, 1);

  sample = second; image = jpeg; type = 'image/jpeg';
  await f.timers.next();
  const b = await widget.next('nowPlaying');
  assert.ok(b.trackKey && b.trackKey !== a.trackKey && !b.trackKey.includes('Music'));
  assertPlayback(b, track('musicbee', 'playing', 'Tema B', 'Otra artista', 'Disco B', b.trackKey, `${ARTWORK}?v=${encodeURIComponent(b.trackKey)}`));
  await assertArtwork(f, b.artwork, jpeg, 'image/jpeg');
  sample = { ...second, state: 'Stopped' };
  await f.timers.next();
  assertPlayback(await widget.next('nowPlaying'), blank('musicbee', 'stopped'));
  assert.deepEqual(f.requests.map(({ url, method }) => [url, method]), ['', '/artwork', '', '', '', '/artwork', ''].map(p => [MBXHUB + '/nowplaying' + p, 'GET']));
  assert.ok(f.requests.every(r => r.redirect === 'error'));
});

test('MusicBee failures are idle with status errors, with recovery on the next regular poll', async t => {
  let failure = 'offline';
  const f = await fixture(t, url => {
    if (failure === 'offline') throw new TypeError('fetch failed', { cause: Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }) });
    if (failure === 'html') return new Response('not json');
    if (failure === 'http') return new Response(null, { status: 503 });
    return url.endsWith('/artwork') ? new Response(null, { status: 404 }) : Response.json(tags);
  });
  const widget = await f.stream('widget'), panel = await f.stream('panel');
  await widget.next('nowPlaying'); await panel.next('status');
  await f.save({ nowPlaying: { source: 'musicbee' } });
  assertPlayback(await widget.next('nowPlaying'), blank('musicbee'));
  const offline = 'No se pudo conectar con el complemento de MusicBee.';
  assert.deepEqual((await panel.next('status', s => s.nowPlaying?.error)).nowPlaying, status('musicbee', 'idle', offline));
  assert.deepEqual((await f.get('/api/status')).nowPlaying, status('musicbee', 'idle', offline));
  assert.equal(f.requests.length, 1);
  failure = 'html';
  const cadence = await f.timers.next();
  const invalid = 'El complemento de MusicBee devolvió datos de reproducción no válidos.';
  assert.deepEqual((await panel.next('status', s => s.nowPlaying?.error === invalid)).nowPlaying, status('musicbee', 'idle', invalid));
  const late = await f.stream('widget');
  assertPlayback(await late.next('nowPlaying'), blank('musicbee'));
  late.close();
  assert.deepEqual(await f.call('GET', ARTWORK), { status: 404, body: NO_ARTWORK });
  assert.equal(f.requests.length, 2, 'only one metadata request per poll');
  failure = 'http';
  assert.equal(await f.timers.next(), cadence);
  const httpError = 'El complemento de MusicBee devolvió HTTP 503.';
  assert.deepEqual((await panel.next('status', s => s.nowPlaying?.error === httpError)).nowPlaying, status('musicbee', 'idle', httpError));
  assert.equal(f.requests.length, 3);
  failure = null;
  assert.equal(await f.timers.next(), cadence);
  assertPlayback(await widget.next('nowPlaying'), track('musicbee', 'playing', 'Tema A', 'Artista', 'Disco', 'mb#a'));
  assert.deepEqual((await panel.next('status', s => s.nowPlaying?.state === 'playing')).nowPlaying, status('musicbee', 'playing'));
  assert.deepEqual(await f.call('GET', ARTWORK), { status: 404, body: NO_ARTWORK });
  await f.timers.next();
  assert.equal(f.requests.filter(r => r.url.endsWith('/artwork')).length, 1, 'absent cover is cached for this track too');
});

for (const [description, artwork] of [
  ['HTML mislabeled as PNG', () => new Response('<html>Not an image</html>', { headers: { 'content-type': 'image/png' } })],
  ['a failed artwork request', () => new Response(null, { status: 500 })],
]) {
  test(`MusicBee ignores ${description} without dropping the track`, async t => {
    const f = await fixture(t, url => url.endsWith('/artwork') ? artwork() : Response.json(tags));
    const panel = await f.stream('panel');
    await f.save({ nowPlaying: { source: 'musicbee' } });
    await panel.next('status', s => s.nowPlaying?.source === 'musicbee' && (s.nowPlaying.state === 'playing' || s.nowPlaying.error));
    const widget = await f.stream('widget');
    assertPlayback(await widget.next('nowPlaying'), track('musicbee', 'playing', 'Tema A', 'Artista', 'Disco', 'mb#a'));
    assert.deepEqual(await f.call('GET', ARTWORK), { status: 404, body: NO_ARTWORK });
    assert.deepEqual((await f.get('/api/status')).nowPlaying, status('musicbee', 'playing'));
  });
}

const artworkLimit = 5 * 1024 ** 2;
const chunkSize = 64 * 1024;
for (const [description, contentLength, expectedPulls] of [
  ['without Content-Length', undefined, artworkLimit / chunkSize + 1],
  ['with oversized Content-Length', 256 * chunkSize, 0],
]) {
  test(`MusicBee cancels oversized streamed artwork ${description} without dropping the track`, async t => {
    const chunk = new Uint8Array(chunkSize);
    chunk.set(png);
    let pulled = 0, cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        if (pulled === 256) { controller.close(); return; }
        pulled++;
        controller.enqueue(chunk);
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const headers = { 'content-type': 'image/png', ...(contentLength && { 'content-length': String(contentLength) }) };
    const f = await fixture(t, url => url.endsWith('/artwork') ? new Response(body, { headers }) : Response.json(tags));
    const widget = await f.stream('widget');
    await f.save({ nowPlaying: { source: 'musicbee' } });
    const playback = await widget.next('nowPlaying', v => v.state === 'playing');
    assert.equal(cancelled, true, `upstream was not cancelled after ${pulled} chunks`);
    assert.equal(pulled, expectedPulls);
    assertPlayback(playback, track('musicbee', 'playing', 'Tema A', 'Artista', 'Disco', 'mb#a'));
    assert.deepEqual(await f.call('GET', ARTWORK), { status: 404, body: NO_ARTWORK });
    assert.deepEqual((await f.get('/api/status')).nowPlaying, status('musicbee', 'playing'));
  });
}

for (const [contentType, image, headers] of [
  ['image/gif', Uint8Array.from(Buffer.from('GIF89a')), {}],
  ['image/webp', Uint8Array.from(Buffer.from('RIFF\x04\x00\x00\x00WEBP')), { 'content-type': 'text/html' }],
]) {
  test(`MusicBee detects ${contentType} even when the signature is split and Content-Type cannot be trusted`, async t => {
    const f = await fixture(t, url => url.endsWith('/artwork') ? new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(image.subarray(0, 3));
        controller.enqueue(image.subarray(3));
        controller.close();
      },
    }), { headers }) : Response.json(tags));
    const widget = await f.stream('widget');
    await f.save({ nowPlaying: { source: 'musicbee' } });
    const artwork = `${ARTWORK}?v=mb%23a`;
    assertPlayback(await widget.next('nowPlaying', v => v.state === 'playing'), track('musicbee', 'playing', 'Tema A', 'Artista', 'Disco', 'mb#a', artwork));
    await assertArtwork(f, artwork, image, contentType);
  });
}

test('MusicBee accepts a PNG exactly at the artwork size limit', async t => {
  const image = new Uint8Array(artworkLimit);
  image.set(png);
  const f = await fixture(t, url => url.endsWith('/artwork') ? new Response(image, {
    headers: { 'content-type': 'image/png', 'content-length': String(image.byteLength) },
  }) : Response.json(tags));
  const widget = await f.stream('widget');
  await f.save({ nowPlaying: { source: 'musicbee' } });
  const artwork = `${ARTWORK}?v=mb%23a`;
  assertPlayback(await widget.next('nowPlaying', v => v.state === 'playing'), track('musicbee', 'playing', 'Tema A', 'Artista', 'Disco', 'mb#a', artwork));
  await assertArtwork(f, artwork, image, 'image/png');
});

test('changing config aborts stale polls; off and HTTP stop leave no now-playing timers', async t => {
  const replies = [];
  const f = await fixture(t, () => new Promise(resolve => replies.push(resolve)));
  await f.save({ nowPlaying: { source: 'musicbee' } });
  assert.equal(f.requests.length, 1);
  assert.equal(f.timers.pending.size, 1);
  const other = 'http://192.168.1.21:8080/relay';
  await f.save({ nowPlaying: { mbxhubUrl: other } });
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(f.requests[1].url, `${other}/nowplaying`);
  replies[0](Response.json(tags));
  await setImmediate();
  assert.deepEqual((await f.get('/api/status')).nowPlaying, status('musicbee'));
  assert.equal(f.requests.length, 2, 'stale metadata cannot request a cover');
  await f.save({ nowPlaying: { source: 'off' } });
  assert.equal(f.requests[1].signal.aborted, true);
  assert.equal(f.timers.pending.size, 0);
  replies[1](Response.json(tags)); await setImmediate();
  assert.deepEqual((await f.get('/api/status')).nowPlaying, status('off'));
  assert.equal(f.requests.length, 2);

  await f.save({ nowPlaying: { source: 'musicbee' } });
  assert.equal(f.requests.length, 3);
  await f.app.closeHttp();
  assert.equal(f.requests[2].signal.aborted, true);
  assert.equal(f.timers.pending.size, 0);
  replies[2](Response.json(tags)); await setImmediate();
  assert.equal(f.timers.pending.size, 0, 'late completion cannot schedule another poll');
  assert.equal(f.requests.length, 3);
});

test('Spotify adapter slot exposes account status and honors the adapter’s next-poll delay', async t => {
  const f = await fixture(t);
  const widget = await f.stream('widget'), panel = await f.stream('panel');
  await widget.next('nowPlaying'); await panel.next('status');
  const calls = [];
  f.app.nowPlaying.registerSource('spotify', ({ config }) => ({ read: async ({ signal }) => {
    calls.push({ clientId: config.spotify.clientId, signal });
    return calls.length === 1 ? { state: 'idle', account: 'Cuenta de prueba', retryAfterMs: 12000 } :
      { state: 'playing', title: 'Pista', trackKey: 'sp1', account: 'Cuenta de prueba' };
  } }));
  await f.save({ spotify: { clientId: 'synthetic-id' }, nowPlaying: { source: 'spotify' } });
  const panelConfig = await panel.next('config', c => c.nowPlaying?.source === 'spotify');
  assert.deepEqual(panelConfig.spotify, { clientId: 'synthetic-id' });
  await f.save({ tts: { rate: 1.2 } });
  const laterConfig = await panel.next('config', c => c.tts?.rate === 1.2);
  assert.deepEqual(laterConfig.nowPlaying, panelConfig.nowPlaying);
  assert.deepEqual(laterConfig.spotify, panelConfig.spotify);
  assertPlayback(await widget.next('nowPlaying'), blank('spotify'));
  assert.deepEqual((await f.get('/api/status')).nowPlaying, status('spotify', 'idle', null, 'Cuenta de prueba'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].clientId, 'synthetic-id');
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(await f.timers.next(), 12000);
  assertPlayback(await widget.next('nowPlaying'), track('spotify', 'playing', 'Pista', '', '', 'sp1'));
  assert.deepEqual((await f.get('/api/status')).nowPlaying, status('spotify', 'playing', null, 'Cuenta de prueba'));
  assert.equal(calls.length, 2);
  assert.deepEqual(f.requests, []);
  await f.app.closeHttp();
  assert.equal(f.timers.pending.size, 0, 'stop also cancels a scheduled poll');
});
