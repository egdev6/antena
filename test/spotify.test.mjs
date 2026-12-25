import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { json } from 'node:stream/consumers';
import { setImmediate } from 'node:timers/promises';
import { createApp } from '../src/server.mjs';
import { settleApp, tempDir } from './helpers/temp-dir.mjs';

const AUTH = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';
const PROFILE = 'https://api.spotify.com/v1/me';
const CURRENT = `${PROFILE}/player/currently-playing`;
const ARTWORK = '/api/nowplaying/artwork';
const AUTH_ROUTE = '/api/spotify/auth';
const LOGOUT_ROUTE = '/api/spotify/logout';
const CLIENT = 'test-client-id';
const CODE = 'test-authorization-code';
const ACCESS = 'fixture-access-token-1', REFRESH = 'fixture-refresh-token-1';
const ACCOUNT = 'Tu cuenta de Spotify';
const EXPIRED = 'El permiso ha caducado: vuelve a pulsar «Conectar Spotify».';
const DISCONNECTED = 'Conecta tu cuenta de Spotify (Conexiones › Spotify).';
const DENIED = 'Spotify no autorizó la lectura. Vuelve a conectar tu cuenta.';
const LIMITED = 'Spotify ha limitado las consultas. Se reintentará automáticamente.';
const token = (overrides = {}) => Response.json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600, ...overrides });
const empty = (status = 204, headers) => new Response(null, { status, headers });
const status = (state, error = null, account = ACCOUNT, source = 'spotify') => ({ source, state, error, account });
const sample = (is_playing = true, images = [], id = 'track-1') => Response.json({
  is_playing, item: { id, name: 'Un tema', artists: [{ name: 'Una artista' }, { name: 'Otro artista' }], album: { name: 'El disco', images } },
});
const blank = { source: 'spotify', state: 'idle', title: '', artist: '', album: '', trackKey: null, artwork: null };
const track = (state = 'playing', artwork = null) => ({
  ...blank, state, title: 'Un tema', artist: 'Una artista, Otro artista', album: 'El disco', trackKey: 'track-1', artwork,
});

function fakeTimers() {
  const pending = new Map();
  return {
    setTimeout(fn, delay) { const id = Symbol(); pending.set(id, { fn, delay }); return id; },
    clearTimeout(id) { pending.delete(id); },
    async next() {
      assert.equal(pending.size, 1, 'exactly one next poll or deadline is scheduled');
      const [[id, { fn, delay }]] = pending;
      pending.delete(id);
      fn();
      await setImmediate();
      return delay;
    },
  };
}

async function fixture(t, { clientId = CLIENT, respond = () => undefined } = {}) {
  const dataDir = await tempDir('antena-spotify-');
  const calls = [];
  const nowPlayingFetch = async (target, options) => {
    const request = { ...options, url: String(target) };
    calls.push(request);
    const reply = respond(request);
    if (reply) return reply;
    if (request.url === TOKEN && request.body.get('grant_type') === 'authorization_code') return token();
    if (request.url === PROFILE) return empty(403); // Profile data may not be available with the playback scope.
    if (request.url === CURRENT) return empty();
    throw new Error('Unexpected upstream request in Spotify fixture');
  };
  async function start() {
    const timers = fakeTimers();
    const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {}, nowPlayingFetch, nowPlayingTimers: timers });
    let closing;
    const close = () => closing ??= app.closeHttp().then(() => settleApp(app));
    t.after(close);
    await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
    const { port } = app.server.address();
    assert.notEqual(port, 4500);
    const base = `http://127.0.0.1:${port}`;
    const request = (url, options) => fetch(base + url, { signal: AbortSignal.timeout(5000), ...options });
    const call = async (method, url, body, headers) => {
      const res = await request(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    const get = async url => { const r = await call('GET', url); assert.equal(r.status, 200); return r.body; };
    const save = async body => { const r = await call('PUT', '/api/config', body); assert.equal(r.status, 200); return r.body.config; };
    const authorize = async () => {
      const r = await call('POST', AUTH_ROUTE);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(Object.keys(r.body), ['url']);
      return new URL(r.body.url);
    };
    const callback = async ({ state, code = CODE, error } = {}) => {
      const query = new URLSearchParams({ ...(state && { state }), ...(code && { code }), ...(error && { error }) });
      const res = await request(`/oauth/spotify?${query}`, { headers: { 'sec-fetch-site': 'cross-site' } });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /^text\/html;/);
      return res.text();
    };
    const connect = async () => {
      const url = await authorize();
      assert.match(await callback({ state: url.searchParams.get('state') }), /<h1>Spotify conectado<\/h1>/);
      return url;
    };
    async function stream(client) {
      const controller = new AbortController();
      t.after(() => controller.abort());
      const res = await request(`/api/stream?client=${client}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /^text\/event-stream/);
      const reader = res.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      return {
        close: () => controller.abort(),
        async next(event, predicate = () => true) {
          for (;;) {
            const i = buffer.indexOf('\n\n');
            if (i === -1) {
              const { value, done } = await reader.read();
              assert.equal(done, false, `SSE ended before ${event}`);
              buffer += decoder.decode(value, { stream: true });
              continue;
            }
            const frame = buffer.slice(0, i);
            buffer = buffer.slice(i + 2);
            if (!frame.startsWith(`event: ${event}\n`)) continue;
            const data = JSON.parse(frame.split('\ndata: ')[1]);
            if (predicate(data)) return data;
          }
        },
      };
    }
    return { base, request, call, get, save, authorize, callback, connect, stream, timers, calls, close,
      nowPlaying: async () => (await get('/api/status')).nowPlaying,
      reopen: async () => { await close(); return start(); } };
  }
  const f = await start();
  if (clientId) await f.save({ spotify: { clientId } });
  return f;
}

function assertPlayback({ updatedAt, ...playback }, expected) {
  assert.equal(new Date(updatedAt).toISOString(), updatedAt);
  assert.deepEqual(playback, expected);
}

test('Spotify auth uses one public client, a per-request state and S256 PKCE on the listening port', async t => {
  const f = await fixture(t, { clientId: '' });
  const before = await f.get('/api/config');
  const { persistence } = await f.get('/api/status');
  assert.deepEqual(await f.call('POST', AUTH_ROUTE), { status: 400, body: { error: 'Falta el Client ID de tu app de Spotify (Conexiones › Spotify).' } });
  for (const route of [AUTH_ROUTE, LOGOUT_ROUTE]) {
    assert.deepEqual(await f.call('POST', route, undefined, { 'sec-fetch-site': 'cross-site', origin: 'https://example.invalid' }), {
      status: 403, body: { error: 'Origen no permitido para acciones que cambian el directo.' },
    });
  }
  assert.deepEqual(await f.get('/api/config'), before);
  assert.deepEqual((await f.get('/api/status')).persistence, persistence);
  await f.save({ spotify: { clientId: CLIENT } });
  const first = await f.authorize(), second = await f.authorize();
  const params = first.searchParams;
  assert.equal(first.origin + first.pathname, AUTH);
  assert.deepEqual(Object.fromEntries(params), {
    client_id: CLIENT, response_type: 'code', redirect_uri: f.base + '/oauth/spotify', scope: 'user-read-currently-playing',
    state: params.get('state'), code_challenge_method: 'S256', code_challenge: params.get('code_challenge'),
  });
  for (const key of ['state', 'code_challenge']) {
    assert.match(params.get(key), /^[\w-]{43}$/);
    assert.notEqual(params.get(key), second.searchParams.get(key));
  }
  assert.deepEqual(f.calls, []);
});

test('Spotify callback exchanges the verifier, publishes the account while off, and persists only private tokens', async t => {
  const account = 'Cuenta <Spotify>';
  const f = await fixture(t, { respond: r => r.url === PROFILE ? Response.json({ display_name: account }) : undefined });
  const panel = await f.stream('panel');
  assert.deepEqual((await panel.next('status')).nowPlaying, status('idle', null, null, 'off'));
  const url = await f.authorize();
  const html = await f.callback({ state: url.searchParams.get('state') });
  assert.match(html, /<h1>Spotify conectado<\/h1><p>Cuenta: <b>Cuenta &lt;Spotify&gt;<\/b>\./);
  assert.deepEqual(f.calls.map(r => [r.method, r.url]), [['POST', TOKEN], ['GET', PROFILE]]);
  const [exchange, profile] = f.calls;
  const verifier = exchange.body.get('code_verifier');
  assert.match(verifier, /^[\w-]{43}$/);
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.deepEqual(Object.fromEntries(exchange.body), {
    code: CODE, client_id: CLIENT, redirect_uri: f.base + '/oauth/spotify', grant_type: 'authorization_code', code_verifier: verifier,
  });
  assert.deepEqual(exchange.headers, { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(new Headers(profile.headers).get('authorization'), `Bearer ${ACCESS}`);
  assert.deepEqual((await panel.next('status', s => s.nowPlaying.account)).nowPlaying, status('idle', null, account, 'off'));
  panel.close();
  for (const config of [await f.get('/api/config'), (await f.get('/api/state')).config]) {
    assert.deepEqual(config.spotify, { clientId: CLIENT });
    for (const secret of [ACCESS, REFRESH, CODE, verifier]) assert.ok(!JSON.stringify(config).includes(secret));
  }
  const reopened = await f.reopen();
  assert.deepEqual(await reopened.nowPlaying(), status('idle', null, account, 'off'));
  await reopened.save({ nowPlaying: { source: 'spotify' } });
  assert.equal(f.calls[2].url, CURRENT);
  assert.equal(new Headers(f.calls[2].headers).get('authorization'), `Bearer ${ACCESS}`);
});

test('Spotify callback rejects unknown, spent and expired state, and cannot be reached on a foreign host', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = await fixture(t);
  const spent = (await f.connect()).searchParams.get('state');
  const pending = (await f.authorize()).searchParams.get('state');
  const foreign = await new Promise((resolve, reject) => {
    http.get(`${f.base}/oauth/spotify?code=${CODE}&state=${pending}`, { headers: { host: 'example.invalid' }, signal: AbortSignal.timeout(5000) }, resolve).once('error', reject);
  });
  assert.equal(foreign.statusCode, 403);
  assert.deepEqual(await json(foreign), { error: 'Host no permitido: usa localhost, 127.0.0.1 o la IP del panel.' });
  const before = await f.get('/api/config');
  const { persistence, nowPlaying } = await f.get('/api/status');
  assert.match(await f.callback({ state: pending, code: '', error: 'access_denied' }), /<h1>No se pudo conectar<\/h1><p>Has cancelado el permiso\.<\/p>/);
  const expired = (await f.authorize()).searchParams.get('state');
  t.mock.timers.tick(15 * 60_000 + 1);
  for (const state of [undefined, 'unknown', spent, pending, expired]) {
    const html = await f.callback({ state });
    assert.ok(html.includes(`<h1>No se pudo conectar</h1><p>${EXPIRED}</p>`));
  }
  assert.deepEqual(f.calls.map(r => r.url), [TOKEN, PROFILE]);
  assert.deepEqual(await f.get('/api/config'), before);
  const after = await f.get('/api/status');
  assert.deepEqual(after.persistence, persistence);
  assert.deepEqual(after.nowPlaying, nowPlaying);
});

test('Spotify restarts a selected source on OAuth and publishes playing, paused and 204 idle', async t => {
  let response = () => sample();
  const f = await fixture(t, { respond: r => r.url === CURRENT ? response() : undefined });
  await f.save({ nowPlaying: { source: 'spotify' } });
  assert.deepEqual(await f.nowPlaying(), status('idle', DISCONNECTED, null));
  assert.deepEqual(f.calls, []);
  const widget = await f.stream('widget');
  assertPlayback(await widget.next('nowPlaying'), blank);
  await f.connect();
  assertPlayback(await widget.next('nowPlaying'), track());
  assert.deepEqual(await f.nowPlaying(), status('playing'));
  response = () => sample(false);
  await f.timers.next();
  assertPlayback(await widget.next('nowPlaying'), track('paused'));
  assert.deepEqual(await f.nowPlaying(), status('paused'));
  response = empty;
  await f.timers.next();
  assertPlayback(await widget.next('nowPlaying'), blank);
  assert.deepEqual(await f.nowPlaying(), status('idle'));
  assert.deepEqual(f.calls.map(r => r.url), [TOKEN, PROFILE, CURRENT, CURRENT, CURRENT]);
  for (const r of f.calls.slice(2)) {
    assert.equal(r.method, 'GET');
    assert.equal(new Headers(r.headers).get('authorization'), `Bearer ${ACCESS}`);
    assert.ok(r.signal instanceof AbortSignal);
  }
});

test('Spotify refreshes on 401 once per poll, retains or rotates the refresh token, and refreshes on expiry', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const renewed = 'fixture-access-token-2', rotated = 'fixture-refresh-token-2';
  let attempts = 0, refreshes = 0, alwaysUnauthorized = false;
  const f = await fixture(t, { respond: r => {
    if (r.url === CURRENT) return ++attempts === 1 || alwaysUnauthorized ? empty(401) : sample();
    if (r.url === TOKEN && r.body.get('grant_type') === 'refresh_token') {
      return token({ access_token: renewed, refresh_token: ++refreshes === 2 ? rotated : undefined });
    }
  } });
  await f.connect();
  const panel = await f.stream('panel');
  await f.save({ nowPlaying: { source: 'spotify' } });
  // Refresh persists asynchronously; wait for its public status rather than racing the disk write.
  const waitFor = async (state, error = null) => {
    const event = await panel.next('status', s => s.nowPlaying.state === state && s.nowPlaying.error === error);
    assert.deepEqual(event.nowPlaying, status(state, error));
  };
  await waitFor('playing');
  const currentRequests = () => f.calls.filter(r => r.url === CURRENT);
  const assertRefresh = (r, refresh_token) => {
    assert.equal(r.method, 'POST');
    assert.deepEqual(r.headers, { 'Content-Type': 'application/x-www-form-urlencoded' });
    assert.deepEqual(Object.fromEntries(r.body), { client_id: CLIENT, refresh_token, grant_type: 'refresh_token' });
  };
  assert.deepEqual(f.calls.map(r => r.url), [TOKEN, PROFILE, CURRENT, TOKEN, CURRENT]);
  assertRefresh(f.calls[3], REFRESH);
  assert.deepEqual(currentRequests().map(r => new Headers(r.headers).get('authorization')), [`Bearer ${ACCESS}`, `Bearer ${renewed}`]);
  alwaysUnauthorized = true;
  await f.timers.next();
  await waitFor('idle', DENIED);
  assert.deepEqual(f.calls.slice(5).map(r => r.url), [CURRENT, TOKEN, CURRENT]);
  assertRefresh(f.calls[6], REFRESH);
  alwaysUnauthorized = false;
  t.mock.timers.tick(3600_000);
  await f.timers.next();
  await waitFor('playing');
  assert.deepEqual(f.calls.slice(8).map(r => r.url), [TOKEN, CURRENT]);
  assertRefresh(f.calls[8], rotated);
});

test('Spotify 429 waits for Retry-After before polling again', async t => {
  let reads = 0;
  const f = await fixture(t, { respond: r => r.url === CURRENT && ++reads === 1 ? empty(429, { 'Retry-After': '12' }) : undefined });
  await f.connect();
  await f.save({ nowPlaying: { source: 'spotify' } });
  assert.deepEqual(await f.nowPlaying(), status('idle', LIMITED));
  assert.equal(reads, 1);
  assert.equal(await f.timers.next(), 12_000);
  assert.equal(reads, 2);
  assert.deepEqual(await f.nowPlaying(), status('idle'));
  assert.deepEqual(f.calls.map(r => r.url), [TOKEN, PROFILE, CURRENT, CURRENT]);
});

test('Spotify serves the largest authorized album art, never forwarding credentials or requesting other hosts', async t => {
  const large = 'https://i.scdn.co/image/large', small = 'https://i.scdn.co/image/small';
  const invalid = ['http://i.scdn.co/image/no-tls', 'https://i.scdn.co.example.invalid/image/foreign',
    'https://i.scdn.co@example.invalid/image/userinfo', 'https://user@i.scdn.co/image/credentials', 'https://i.scdn.co:444/image/port',
    'blob:https://i.scdn.co/image/non-https'];
  const untrusted = invalid.map(url => ({ url, height: 1000, width: 1000 }));
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  let next = () => sample(true, [...untrusted, { url: small, width: 64, height: 64 }, { url: large, width: 640, height: 640 }]);
  const f = await fixture(t, { respond: r => r.url === CURRENT ? next() : r.url === large ? new Response(png, { headers: { 'content-type': 'image/png' } }) : undefined });
  const widget = await f.stream('widget');
  await f.connect();
  await f.save({ nowPlaying: { source: 'spotify' } });
  const artwork = `${ARTWORK}?v=track-1`;
  assertPlayback(await widget.next('nowPlaying', v => v.artwork), track('playing', artwork));
  const image = await f.request(artwork);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), png);
  const artworkRequest = f.calls[3];
  assert.equal(artworkRequest.method, 'GET');
  assert.equal(artworkRequest.redirect, 'error');
  assert.ok(artworkRequest.signal instanceof AbortSignal);
  assert.equal(new Headers(artworkRequest.headers).get('authorization'), null);
  next = () => sample(true, untrusted, 'track-2');
  await f.timers.next();
  assertPlayback(await widget.next('nowPlaying', v => v.trackKey === 'track-2'), { ...track(), trackKey: 'track-2' });
  assert.deepEqual(await f.call('GET', `${ARTWORK}?v=track-2`), { status: 404, body: { error: 'No hay portada disponible' } });
  assert.deepEqual(f.calls.map(r => r.url), [TOKEN, PROFILE, CURRENT, large, CURRENT]);
});

test('Spotify cancels oversized streamed artwork without Content-Length and keeps the track', async t => {
  const url = 'https://i.scdn.co/image/oversized';
  const chunk = new Uint8Array(64 * 1024);
  chunk.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let pulled = 0, cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (pulled === 256) { controller.close(); return; }
      pulled++;
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const f = await fixture(t, { respond: r => {
    if (r.url === CURRENT) return sample(true, [{ url }]);
    if (r.url === url) return new Response(body, { headers: { 'content-type': 'image/png' } });
  } });
  const widget = await f.stream('widget');
  await f.connect();
  await f.save({ nowPlaying: { source: 'spotify' } });
  const playback = await widget.next('nowPlaying', v => v.state === 'playing');
  assert.equal(cancelled, true, `upstream was not cancelled after ${pulled} chunks`);
  assert.equal(pulled, (5 * 1024 ** 2) / chunk.byteLength + 1);
  assertPlayback(playback, track());
  assert.deepEqual(await f.call('GET', ARTWORK), { status: 404, body: { error: 'No hay portada disponible' } });
  assert.deepEqual(await f.nowPlaying(), status('playing'));
  assert.deepEqual(f.calls.map(r => r.url), [TOKEN, PROFILE, CURRENT, url]);
});

test('Spotify logout clears the account and cancels refresh without reviving tokens on restart', async t => {
  let refreshReply, resuming = false;
  const f = await fixture(t, { respond: r => {
    if (r.url === CURRENT) return resuming ? empty(401) : sample();
    if (r.url === TOKEN && r.body.get('grant_type') === 'refresh_token') return new Promise(resolve => { refreshReply = resolve; });
  } });
  await f.connect();
  await f.save({ nowPlaying: { source: 'spotify' } });
  assert.deepEqual(await f.nowPlaying(), status('playing'));
  const pending = (await f.authorize()).searchParams.get('state');
  resuming = true;
  await f.timers.next();
  assert.equal(typeof refreshReply, 'function');
  const refresh = f.calls.at(-1);
  assert.equal(refresh.signal.aborted, false);
  assert.deepEqual(await f.call('POST', LOGOUT_ROUTE), { status: 200, body: { ok: true } });
  assert.equal(refresh.signal.aborted, true);
  refreshReply(token({ access_token: 'late-access' }));
  await setImmediate();
  assert.deepEqual(await f.nowPlaying(), status('idle', DISCONNECTED, null));
  assert.ok((await f.callback({ state: pending })).includes(EXPIRED));
  assert.deepEqual(await f.get('/api/config?path=spotify'), { path: 'spotify', value: { clientId: CLIENT } });
  const reopened = await f.reopen();
  assert.deepEqual(await reopened.nowPlaying(), status('idle', DISCONNECTED, null));
  assert.deepEqual(f.calls.map(r => r.url), [TOKEN, PROFILE, CURRENT, CURRENT, TOKEN]);
});
