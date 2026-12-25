// Spotify for «Ahora suena»: loopback OAuth with PKCE and read-only playback access.
import { createHash, randomBytes } from 'node:crypto';
import { httpError } from './http-util.mjs';

const AUTH = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';
const PROFILE = 'https://api.spotify.com/v1/me';
const CURRENT = `${PROFILE}/player/currently-playing`;
const SCOPE = 'user-read-currently-playing';
const STATE_TTL = 15 * 60_000;
const DISCONNECTED = 'Conecta tu cuenta de Spotify (Conexiones › Spotify).';
const AUTH_CHANGED = 'La conexión de Spotify ha cambiado: vuelve a pulsar «Conectar Spotify».';
const DENIED = 'Spotify no autorizó la lectura. Vuelve a conectar tu cuenta.';
const READ_FAILED = 'No se pudo leer la reproducción de Spotify.';
const text = value => typeof value === 'string' ? value.trim().toWellFormed() : '';
const discard = response => { void response.body?.cancel().catch(() => {}); };
class SpotifyError extends Error {}

function limited(response) {
  const value = response.headers.get('retry-after');
  const milliseconds = /^\d+$/.test(value ?? '') ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Object.assign(new SpotifyError('Spotify ha limitado las consultas. Se reintentará automáticamente.'), {
    retryAfterMs: Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : undefined,
  });
}

function bestArtwork(images) {
  let best, bestArea = -1;
  for (const image of Array.isArray(images) ? images : []) {
    if (typeof image?.url !== 'string') continue;
    try {
      const url = new URL(image.url);
      if (url.protocol !== 'https:' || url.origin !== 'https://i.scdn.co' || url.username || url.password) continue;
      const area = (image.width || 1) * (image.height || 1);
      if (area > bestArea) { best = url.href; bestArea = area; }
    } catch { /* Invalid URL, not an artwork candidate. */ }
  }
  return best;
}

export class Spotify {
  #pending = new Map();
  #authVersion = 0;

  constructor(store, { fetch = globalThis.fetch } = {}) {
    this.store = store;
    this.fetch = fetch;
  }

  get #token() { return this.store.secrets.spotify; }
  get clientId() { return text(this.store.config.spotify?.clientId); }
  get account() { return this.#token?.access ? this.#token.account || 'Tu cuenta de Spotify' : null; }

  authUrl(redirect) {
    const clientId = this.clientId;
    if (!clientId) throw httpError(400, 'Falta el Client ID de tu app de Spotify (Conexiones › Spotify).');
    const at = Date.now();
    for (const [state, flow] of this.#pending) if (at - flow.at > STATE_TTL) this.#pending.delete(state);
    const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url');
    this.#pending.set(state, { clientId, redirect, verifier, at });
    const url = new URL(AUTH);
    url.search = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: SCOPE, state,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
    return url.href;
  }

  async finishAuth(code, state, providerError) {
    const flow = this.#pending.get(state);
    this.#pending.delete(state);
    if (!flow || Date.now() - flow.at > STATE_TTL) throw new SpotifyError('El permiso ha caducado: vuelve a pulsar «Conectar Spotify».');
    if (providerError) throw new SpotifyError(providerError === 'access_denied' ? 'Has cancelado el permiso.' : 'Spotify no dio el permiso.');
    if (!code) throw new SpotifyError('Falta el código de Spotify: vuelve a pulsar «Conectar Spotify».');
    if (flow.clientId !== this.clientId) throw new SpotifyError(AUTH_CHANGED);
    const version = ++this.#authVersion;
    const ensureCurrent = () => {
      if (version !== this.#authVersion || flow.clientId !== this.clientId) throw new SpotifyError(AUTH_CHANGED);
    };
    const signal = AbortSignal.timeout(5000);
    const grant = await this.#tokenCall({ code, client_id: flow.clientId, redirect_uri: flow.redirect,
      grant_type: 'authorization_code', code_verifier: flow.verifier }, this.fetch, signal);
    ensureCurrent();
    if (!grant.refresh) throw new SpotifyError('Spotify no devolvió un permiso renovable.');
    // Some apps may not be able to read a profile with the playback scope. Stay connected either way.
    let account = null;
    try {
      const response = await this.fetch(PROFILE, { method: 'GET', headers: { Authorization: `Bearer ${grant.access}` }, redirect: 'error', signal });
      if (response.ok) account = text((await response.json())?.display_name) || null;
      else discard(response);
    } catch { /* A missing display name must not prevent playback access. */ }
    ensureCurrent();
    await this.store.setSecret('spotify', { ...grant, account, clientId: flow.clientId });
    ensureCurrent();
    return account;
  }

  async logout() {
    this.#authVersion++;
    this.#pending.clear();
    await this.store.setSecret('spotify', undefined);
  }

  async #tokenCall(params, fetch, signal) {
    signal?.throwIfAborted();
    let response;
    try {
      response = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params), redirect: 'error', signal });
    } catch { throw new SpotifyError('No se pudo contactar con Spotify.'); }
    if (!response.ok) {
      discard(response);
      if (response.status === 429) throw limited(response);
      throw new SpotifyError(`Spotify no dio el permiso (HTTP ${response.status}).`);
    }
    const value = await response.json().catch(() => null);
    signal?.throwIfAborted();
    const ttl = value?.expires_in * 1000;
    if (!text(value?.access_token) || !Number.isFinite(ttl) || ttl <= 0) throw new SpotifyError('Spotify devolvió un permiso no válido.');
    return { access: value.access_token, refresh: text(value.refresh_token), expiresAt: Date.now() + ttl - Math.min(60_000, ttl / 10) };
  }

  async accessToken({ clientId = this.clientId, fetch = this.fetch, signal, forceRefresh = false } = {}) {
    const current = this.#token;
    if (!current?.access) throw new SpotifyError(DISCONNECTED);
    if (current.clientId !== clientId || clientId !== this.clientId) throw new SpotifyError(AUTH_CHANGED);
    if (!forceRefresh && Date.now() < current.expiresAt) return current.access;
    if (!current.refresh) throw new SpotifyError(DENIED);
    const grant = await this.#tokenCall({ client_id: clientId, refresh_token: current.refresh, grant_type: 'refresh_token' }, fetch, signal);
    // A canceled poll or a superseded grant must not write tokens after a logout or reconnect.
    if (this.#token !== current || this.clientId !== clientId) throw new SpotifyError(AUTH_CHANGED);
    const next = { ...current, ...grant, refresh: grant.refresh || current.refresh };
    await this.store.setSecret('spotify', next);
    signal?.throwIfAborted();
    if (this.#token !== next || this.clientId !== clientId) throw new SpotifyError(AUTH_CHANGED);
    return next.access;
  }

  adapter({ config, fetch }) {
    const { clientId } = config.spotify;
    const artworkByReading = new WeakMap();
    const readCurrent = (access, signal) => {
      signal.throwIfAborted();
      return fetch(CURRENT, { method: 'GET', headers: { Authorization: `Bearer ${access}` }, redirect: 'error', signal });
    };
    return {
      read: async ({ signal }) => {
        const options = { clientId, fetch, signal };
        try {
          let response = await readCurrent(await this.accessToken(options), signal);
          if (response.status === 401) {
            discard(response);
            response = await readCurrent(await this.accessToken({ ...options, forceRefresh: true }), signal);
          }
          if (response.status === 204) return { state: 'idle', account: this.account };
          if (response.status !== 200) {
            discard(response);
            if (response.status === 429) throw limited(response);
            throw new SpotifyError(response.status === 401 ? DENIED : `Spotify devolvió HTTP ${response.status}.`);
          }
          const data = await response.json();
          const item = data?.item;
          if (!item) return { state: 'idle', account: this.account };
          const reading = { state: data.is_playing ? 'playing' : 'paused', account: this.account, title: item.name,
            artist: Array.isArray(item.artists) ? item.artists.map(artist => text(artist?.name)).filter(Boolean).join(', ') : '',
            album: item.album?.name, trackKey: item.id };
          if (Array.isArray(item.album?.images)) artworkByReading.set(reading, item.album.images);
          return reading;
        } catch (error) {
          signal.throwIfAborted();
          const reason = error instanceof SpotifyError ? error : null;
          return { state: 'idle', account: this.account, error: reason?.message ?? READ_FAILED, retryAfterMs: reason?.retryAfterMs };
        }
      },
      readArtwork: async (reading, { signal }) => {
        signal.throwIfAborted();
        const artworkUrl = bestArtwork(artworkByReading.get(reading));
        if (!artworkUrl) return null;
        // Never follow a CDN redirect or send the playback token to the image host.
        try {
          const response = await fetch(artworkUrl, { method: 'GET', redirect: 'error', signal });
          const contentType = response.headers.get('content-type');
          if (!response.ok || !contentType?.toLowerCase().startsWith('image/')) { discard(response); return null; }
          return { bytes: new Uint8Array(await response.arrayBuffer()), contentType };
        } catch {
          signal.throwIfAborted();
          return null;
        }
      },
    };
  }
}
