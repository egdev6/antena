// Source-neutral polling and the public snapshots for «Ahora suena» (#465).
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';

export const NOW_PLAYING_SOURCES = Object.freeze(['off', 'musicbee', 'spotify']);
export const DEFAULT_NOW_PLAYING = Object.freeze({ source: 'off', mbxhubUrl: 'http://127.0.0.1:8080' });
export const NOW_PLAYING_ARTWORK_PATH = '/api/nowplaying/artwork';
const POLL_MS = 2000, DEADLINE_MS = 5000;
// 5 MiB per cover, checked against both Content-Length and the actual (possibly decoded) body.
const MAX_ARTWORK_BYTES = 5 * 1024 ** 2;

function localIpv4(a, b) {
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function localIpv6(host) {
  if (host === '::1') return true;
  // URL canonicalizes IPv6, but a short hextet such as "fc" is 0x00fc, not in fc00::/7.
  const first = Number.parseInt(host.split(':', 1)[0], 16);
  if ((first & 0xfe00) === 0xfc00) return true;
  const mapped = /^::ffff:([a-f0-9]+):[a-f0-9]+$/.exec(host);
  if (!mapped) return false;
  const high = Number.parseInt(mapped[1], 16);
  return localIpv4(high >> 8, high & 255);
}

function mbxhubBase(value) {
  // Allow the standard loopback name and literal loopback/RFC1918/ULA addresses only;
  // no LAN DNS names, link-local addresses or redirects to another endpoint.
  if (typeof value !== 'string' || value.trim() !== value || !/^https?:\/\/[^/@\\\s?#]+(?:\/[^\\\s?#]*)?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const ip = isIP(host);
    const local = host === 'localhost' ||
      (ip === 4 && localIpv4(...host.split('.').map(Number))) ||
      (ip === 6 && localIpv6(host));
    return local ? url.href.replace(/\/+$/, '') : null;
  } catch { return null; }
}

export const validMbxhubUrl = value => mbxhubBase(value) !== null;

const PLAY_STATES = ['playing', 'paused', 'stopped', 'idle'];
const MBX_STATES = new Map([['play', 'playing'], ['pause', 'paused'], ['stop', 'stopped'], ['none', 'idle']]);
const text = value => typeof value === 'string' ? value.trim().toWellFormed() : '';
const idText = value => Number.isFinite(value) ? String(value) : text(value);
const hashKey = (prefix, value) => `${prefix}-${createHash('sha256').update(value).digest('hex')}`;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = value => new Map((record(value) ? Object.entries(value) : []).map(([k, v]) => [k.toLowerCase().replace(/[_-]/g, ''), v]));
function pick(groups, names, parse) {
  for (const group of groups) for (const name of names) {
    const value = parse(group.get(name));
    if (value !== '' && value !== undefined) return value;
  }
}
function flag(value) {
  const normalized = text(value).toLowerCase();
  if (value === true || value === 1 || normalized === 'true' || normalized === '1') return true;
  if (value === false || value === 0 || normalized === 'false' || normalized === '0') return false;
}
function mbxState(value) {
  const name = text(value).toLowerCase();
  if (PLAY_STATES.includes(name)) return name;
  return MBX_STATES.get(name);
}

// The real MBXHub JSON has not been verified. Assume case-insensitive flat tags or
// a track/currentTrack object, explicit playback text or booleans. A track with no
// flag is treated as playing; isPlaying=false with a track and no state means paused.
function parseMbxhub(body) {
  const root = fields(body);
  const now = fields(root.get('nowplaying') ?? root.get('data') ?? body);
  const track = fields(now.get('currenttrack') ?? now.get('track'));
  const tags = [track, now, root], player = [now, root, track];
  const title = pick(tags, ['title', 'tagtitle', 'tracktitle', 'songtitle', 'name'], text);
  const artist = pick(tags, ['artist', 'tagartist', 'artistname', 'trackartist'], text);
  const album = pick(tags, ['album', 'tagalbum', 'albumtitle', 'albumname'], text);
  const id = pick(tags, ['trackkey', 'trackid', 'id'], idText);
  const file = pick(tags, ['filepath', 'fileurl', 'sourcefileurl', 'trackpath', 'path', 'file'], text);
  // Do not publish local file paths as widget keys, even when supplied as IDs.
  const idIsPath = /^(?:file:|[a-z]:[\\/]|[\\/])/i.test(id ?? '');
  const location = idIsPath ? id : file;
  const trackKey = id && !idIsPath ? id : location ? hashKey('file', location) : undefined;
  const explicit = pick(player, ['state', 'playbackstate', 'playstate', 'playerstate', 'playbackstatus', 'status', 'playing'], mbxState);
  const playing = pick(player, ['isplaying', 'playing'], flag);
  const paused = pick(player, ['ispaused', 'paused'], flag);
  const stopped = pick(player, ['isstopped', 'stopped'], flag);
  const hasTrack = !!(title || trackKey);
  const state = explicit ?? (stopped ? 'stopped' : !hasTrack ? 'idle' : paused || playing === false ? 'paused' : 'playing');
  return { state, title, artist, album, trackKey };
}

const imageType = value => typeof value === 'string' && /^image\/[a-z\d][a-z\d.+-]*(?:\s*;[^\r\n]*)?$/i.test(value);
const discard = response => { void response.body?.cancel().catch(() => {}); };

function artworkType(bytes) {
  const magic = bytes.toString('latin1', 0, 12);
  if (magic.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (magic.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (magic.startsWith('GIF87a') || magic.startsWith('GIF89a')) return 'image/gif';
  if (magic.startsWith('RIFF') && magic.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

/** Artwork admission shared by MusicBee and Spotify. Upstream Content-Type is not trusted. */
export async function readArtworkResponse(response) {
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_ARTWORK_BYTES) {
    discard(response);
    return null;
  }
  if (!response.body) return null;
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ARTWORK_BYTES) return null;
      if (value.byteLength) chunks.push(value);
    }
    const bytes = Buffer.concat(chunks, size);
    const contentType = artworkType(bytes);
    return contentType ? { bytes, contentType } : null;
  } finally {
    // Cancel an unfinished HTTP body without waiting for upstream cleanup.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

class MbxhubError extends Error {}

function createMbxhub({ config, fetch }) {
  const base = mbxhubBase(config.nowPlaying.mbxhubUrl);
  if (!base) throw new MbxhubError('La URL del complemento de MusicBee no es local ni de la LAN privada.');
  async function get(suffix, signal) {
    let response;
    try { response = await fetch(`${base}/nowplaying${suffix}`, { method: 'GET', redirect: 'error', signal }); }
    catch { throw new MbxhubError('No se pudo conectar con el complemento de MusicBee.'); }
    if (!response.ok && !(suffix && response.status === 404)) {
      discard(response);
      throw new MbxhubError(`El complemento de MusicBee devolvió HTTP ${response.status}.`);
    }
    return response;
  }
  return {
    async read({ signal }) {
      const response = await get('', signal);
      if (response.status === 204) return { state: 'idle' };
      try {
        const body = await response.json();
        if (body === null) return { state: 'idle' };
        if (record(body)) return parseMbxhub(body);
      } catch { /* Invalid response or interrupted body. */ }
      throw new MbxhubError('El complemento de MusicBee devolvió datos de reproducción no válidos.');
    },
    async readArtwork(_reading, { signal }) {
      return readArtworkResponse(await get('/artwork', signal));
    },
  };
}

const blank = (source, state = 'idle') => ({ source, state, title: '', artist: '', album: '', artwork: null, trackKey: null });
const unavailable = source => source === 'musicbee' ? 'No se pudo leer la reproducción de MusicBee.' : 'No se pudo leer la reproducción de Spotify.';
function playback(source, reading) {
  const { state } = reading;
  if (state === 'stopped') return blank(source, 'stopped');
  if (state !== 'playing' && state !== 'paused') return blank(source);
  const title = text(reading.title), artist = text(reading.artist), album = text(reading.album);
  const id = idText(reading.trackKey);
  if (!title && !id) return blank(source);
  const trackKey = id || hashKey('tags', JSON.stringify([title, artist, album]));
  return { ...blank(source, state), title, artist, album, trackKey };
}

export class NowPlaying extends EventEmitter {
  #factories = new Map([['musicbee', createMbxhub]]);
  #run = null;
  #snapshot = { ...blank('off'), updatedAt: new Date().toISOString() };
  #status = { source: 'off', state: 'idle', error: null, account: null };
  #artwork = null;

  constructor({ fetch = globalThis.fetch, timers = { setTimeout, clearTimeout } } = {}) {
    super();
    this.fetch = fetch;
    this.timers = timers;
  }

  snapshot() { return { ...this.#snapshot }; }
  status() { return { ...this.#status }; }
  artwork() { return this.#artwork; }

  /** The Spotify factory receives { config: { nowPlaying, spotify }, fetch }.
   *  read({ signal }) returns { state, title?, artist?, album?, trackKey?, account?, error?, retryAfterMs? }.
   *  Optional readArtwork(reading, { signal }) returns { bytes: Uint8Array, contentType } or null.
   *  Both methods must honor cancellation; error/account are already safe public text. */
  registerSource(source, factory) {
    if (source !== 'spotify' || typeof factory !== 'function') throw new TypeError('Adaptador de Spotify no válido');
    this.#factories.set(source, factory);
    if (this.#run?.config.nowPlaying.source === source) this.restart();
  }

  start({ nowPlaying, spotify } = {}) {
    const { source = 'off', mbxhubUrl = DEFAULT_NOW_PLAYING.mbxhubUrl } = nowPlaying ?? {};
    const config = {
      nowPlaying: { source: NOW_PLAYING_SOURCES.includes(source) ? source : 'off', mbxhubUrl },
      spotify: { clientId: text(spotify?.clientId) },
    };
    if (!isDeepStrictEqual(this.#run?.config, config)) this.#start(config);
  }

  // OAuth connection changes can refresh the selected adapter without changing configuration.
  restart() { if (this.#run) this.#start(this.#run.config); }

  stop() {
    const run = this.#run;
    this.#run = null;
    if (!run) return;
    this.#clear(run);
    run.controller?.abort();
  }

  #start(config) {
    this.stop();
    const run = { config, timer: null, controller: null, artworkKey: null };
    const { source } = config.nowPlaying;
    this.#run = run;
    this.#artwork = null;
    let error = null;
    if (source !== 'off') {
      const factory = this.#factories.get(source);
      if (!factory) error = 'Spotify no está disponible.';
      else {
        try { run.adapter = factory({ config: structuredClone(config), fetch: this.fetch }); }
        catch (err) { error = err instanceof MbxhubError ? err.message : unavailable(source); }
      }
    }
    this.#publish(blank(source), error, null);
    if (run.adapter) void this.#poll(run);
  }

  #clear(run) {
    if (run.timer !== null) this.timers.clearTimeout(run.timer);
    run.timer = null;
  }

  #schedule(run, fn, delay) {
    run.timer = this.timers.setTimeout(fn, delay);
    run.timer?.unref?.();
  }

  async #poll(run) {
    if (this.#run !== run) return;
    const { source } = run.config.nowPlaying, controller = new AbortController();
    const { signal } = controller;
    run.controller = controller;
    this.#schedule(run, () => controller.abort(), DEADLINE_MS);
    let next = blank(source), error = null, account = null, delay = POLL_MS;
    try {
      const reading = await run.adapter.read({ signal });
      if (this.#run !== run) return;
      signal.throwIfAborted();
      account = text(reading.account) || null;
      error = text(reading.error) || null;
      if (Number.isFinite(reading.retryAfterMs)) delay = Math.min(2147483647, Math.max(delay, reading.retryAfterMs));
      if (!error) {
        const state = playback(source, reading);
        if (state.trackKey !== null && state.trackKey !== run.artworkKey) {
          let cover = null;
          try {
            const image = await run.adapter.readArtwork?.(reading, { signal });
            signal.throwIfAborted();
            if (image?.bytes instanceof Uint8Array && image.bytes.length && imageType(image.contentType)) cover = image;
          } catch {
            // A failed artwork request must not discard the playback metadata.
          } finally {
            // Atomically replace the cache for the new track; even a missing cover is cached.
            if (this.#run === run) { run.artworkKey = state.trackKey; this.#artwork = cover; }
          }
        }
        if (this.#run !== run) return;
        if (state.trackKey !== null && this.#artwork) state.artwork = `${NOW_PLAYING_ARTWORK_PATH}?v=${encodeURIComponent(state.trackKey)}`;
        next = state;
      }
    } catch (err) { error = err instanceof MbxhubError ? err.message : unavailable(source); }
    finally { this.#clear(run); run.controller = null; }
    if (this.#run !== run) return;
    this.#publish(next, error, account);
    if (this.#run === run) this.#schedule(run, () => { void this.#poll(run); }, delay);
  }

  #publish(next, error, account) {
    const { updatedAt: _updatedAt, ...previous } = this.#snapshot;
    const nextStatus = { source: next.source, state: next.state, error, account };
    const changed = !isDeepStrictEqual(previous, next);
    const statusChanged = !isDeepStrictEqual(this.#status, nextStatus);
    if (changed) this.#snapshot = { ...next, updatedAt: new Date().toISOString() };
    if (statusChanged) this.#status = nextStatus;
    if (changed) this.emit('change', this.snapshot());
    if (statusChanged) this.emit('status', this.status());
  }
}
