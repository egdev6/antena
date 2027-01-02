// Tomas locales de vídeo, independientes de la sesión y la cronología del directo.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { writeJson, serialize } from './json-file.mjs';
import { httpError } from './http-util.mjs';
import { VIDEO_SCRIPT_FORMAT } from './teleprompter.mjs';

const MAX_TAKES = 32;
const MAX_TAKE_BYTES = 128 * 1024;
const MAX_FILE_BYTES = MAX_TAKES * (MAX_TAKE_BYTES + 1) + 32;
const TAKE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const size = value => Buffer.byteLength(serialize(value));
const invalidArchive = () => new Error('Archivo de tomas no válido');

// La API no abre rutas dadas por el cliente. Al arrancar solo se lee el archivo
// propio y acotado, sin seguir enlaces ni cargar una versión desconocida.
async function readArchive(file) {
  const before = await lstat(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > MAX_FILE_BYTES) throw invalidArchive();
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX_FILE_BYTES || st.ino !== before.ino || st.dev !== before.dev)
      throw invalidArchive();
    // Acota también una modificación concurrente después de stat.
    const buffer = Buffer.alloc(st.size + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await fd.read(buffer, used, buffer.length - used, null);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used !== st.size) throw invalidArchive();
    const { version, takes } = JSON.parse(buffer.toString('utf8', 0, used));
    if (version !== 1 || !Array.isArray(takes) || takes.length > MAX_TAKES || takes.some(t =>
      typeof t?.id !== 'string' || !TAKE_ID.test(t.id) || !Array.isArray(t.marks) ||
      (t.pauses !== undefined && !Array.isArray(t.pauses)) || size(t) > MAX_TAKE_BYTES)) throw invalidArchive();
    return takes;
  } finally { await fd.close(); }
}

export class TeleprompterTakes {
  #rows = [];
  #take = null;
  #draft = null;
  #seen = new Map();
  #bytes = 0;
  #observing = false;
  #current = null;
  #plan = null;
  #pause = null;   // pausa con duración en curso, ya apuntada en la toma
  #pauseEndsAt = Infinity;
  #since = 0;      // desde cuándo se confirma la grabación
  #timer = null;
  #dirty = false;
  #writing = null;
  #blocked = false;

  constructor({ dir, teleprompter, log = () => {}, now = Date.now, setTimeout: schedule = setTimeout, clearTimeout: cancel = clearTimeout }) {
    this.file = path.join(dir, 'teleprompter-takes.json');
    this.teleprompter = teleprompter; this.log = log; this.now = now; this.schedule = schedule; this.cancel = cancel;
  }

  async load() {
    try { this.#rows = await readArchive(this.file); }
    catch (err) {
      if (err?.code === 'ENOENT') return;
      // Nunca sobrescribir un archivo ilegible, enlazado o de otra versión.
      this.#blocked = true;
      this.#warn('no se pudo leer el archivo de tomas; no se modificará');
    }
  }

  list() { return this.#rows.map(({ marks, pauses, ...header }) => header); }
  get(id) {
    if (!TAKE_ID.test(id)) throw httpError(400, 'Id de toma de teleprompter no válido');
    const take = this.#rows.find(t => t.id === id);
    if (!take) throw httpError(404, 'No existe esa toma de teleprompter');
    return take;
  }

  #warn(message) { try { this.log('[teleprompter]', message); } catch { /* el registro no controla la grabación */ } }
  #flush() {
    if (!this.#writing && this.#dirty && !this.#blocked) {
      this.#writing = (async () => {
        try {
          while (this.#dirty) {
            this.#dirty = false;
            await writeJson(this.file, null, { text: serialize({ version: 1, takes: this.#rows }) });
          }
        } catch (error) {
          this.#dirty = true;
          throw error;
        } finally { this.#writing = null; }
      })();
      this.#writing.catch(() => this.#warn('no se pudo guardar el archivo de tomas'));
    }
    return this.#writing;
  }
  #save() { this.#dirty = true; this.#flush(); }

  begin() {
    const snap = this.teleprompter.snapshot();
    const { id: scriptId, title: scriptTitle, formato, deck } = snap.script;
    const take = { id: randomUUID(), scriptId, scriptTitle, formato: formato === VIDEO_SCRIPT_FORMAT ? formato : null,
      ...(deck !== undefined && { deck }), startedAt: snap.playback.serverNow, endedAt: null, marks: [] };
    // El flanco fija la hora y el guion aunque el RPC aún no haya contestado.
    // La toma provisional queda fuera del archivo y de todas las lecturas.
    this.#take = this.#draft = take;
    this.#seen.clear();
    // Reserva espacio para la hora de cierre y el aviso aunque la toma llegue al tope.
    this.#bytes = size({ ...take, endedAt: Number.MAX_SAFE_INTEGER, truncated: true });
    this.#observing = true;
    this.teleprompter.on('change', this.#onChange);
    this.#since = snap.playback.serverNow;
    this.#follow(snap, true, { reenter: true });
    this.#trackPause(snap);
  }

  commit() {
    if (!this.#draft) return;
    this.#rows.unshift(this.#draft);
    this.#rows.length = Math.min(this.#rows.length, MAX_TAKES);
    this.#draft = null;
    this.#save();
  }

  discard() {
    if (!this.#draft) return;
    this.end(false);
    this.#draft = null;
  }

  observe(confirmedRecording) {
    if (!this.#take || this.#observing === confirmedRecording) return;
    this.#observing = confirmedRecording;
    if (confirmedRecording) {
      const snap = this.teleprompter.snapshot();
      this.#since = snap.playback.serverNow;
      this.#follow(snap, false);
      this.#trackPause(snap);
    } else this.#suspend(this.now());
  }

  end(confirmedStop) {
    if (!this.#take) return;
    const at = this.now();
    this.#suspend(at);
    this.teleprompter.off('change', this.#onChange);
    if (confirmedStop) {
      this.#take.endedAt = at;
      if (this.#take !== this.#draft) this.#save();
    }
    this.#take = null;
    this.#observing = false;
    this.#seen.clear();
  }

  close() { this.discard(); this.end(false); return this.#flush(); }

  #record(script, index, at) {
    const block = script.blocks[index];
    this.#current = block && { scriptId: script.id, blockId: block.id, index };
    if (!block || this.#take.truncated) return;
    const entered = this.#seen.get(script.id) ?? new Set();
    const mark = { scriptId: script.id, scriptTitle: script.title, blockId: block.id, index, title: block.title,
      repeat: entered.has(block.id), utc_ms: at, elapsed_ms: Math.max(0, at - this.#take.startedAt) };
    const bytes = size(mark) + (this.#take.marks.length ? 1 : 0);
    if (this.#bytes + bytes > MAX_TAKE_BYTES) this.#take.truncated = true;
    else {
      this.#bytes += bytes;
      entered.add(block.id); this.#seen.set(script.id, entered);
      this.#take.marks.push(mark);
    }
    if (this.#take !== this.#draft) this.#save();
  }

  /** Apunta la pausa en curso. Su fin queda en null hasta que acaba de verdad. */
  #trackPause({ script, playback: { pause: current } }) {
    this.#pauseEndsAt = current && !current.held ? current.endsAt : Infinity;
    // una que ya había acabado al empezar a grabar no entra en la toma
    if (current && this.#pauseEndsAt > this.#since) this.#openPause(script, script.pauses[current.index], current.startedAt);
  }
  #openPause(script, { at: word, block: index, ms, text, free }, startedAt) {
    if (this.#pause || this.#take.truncated) return;
    const at = Math.max(startedAt, this.#since);   // nunca antes de empezar a grabar
    const row = { scriptId: script.id, blockId: script.blocks[index].id, index, word: word - script.blocks[index].start, text,
      ...(free && { free: true }), planned_ms: ms ?? null,
      start_utc_ms: at, start_elapsed_ms: Math.max(0, at - this.#take.startedAt), end_utc_ms: null, end_elapsed_ms: null, end: null };
    // Reserva ya el sitio del fin más largo, y el de la lista si es la primera.
    const bytes = size({ ...row, end_utc_ms: Number.MAX_SAFE_INTEGER, end_elapsed_ms: Number.MAX_SAFE_INTEGER, end: 'manual' })
      + (this.#take.pauses ? 1 : size({ pauses: [] }) - 1);
    if (this.#bytes + bytes > MAX_TAKE_BYTES) this.#take.truncated = true;
    else {
      this.#bytes += bytes;
      (this.#take.pauses ??= []).push(row);
      this.#pause = row;
    }
    if (this.#take !== this.#draft) this.#save();
  }
  #closePause(at, end) {
    if (!this.#pause) return;
    at = Math.max(at, this.#pause.start_utc_ms);
    Object.assign(this.#pause, { end_utc_ms: at, end_elapsed_ms: Math.max(0, at - this.#take.startedAt), end });
    this.#pause = null;
    if (this.#take !== this.#draft) this.#save();
  }

  #onChange = (snap, entry) => {
    if (!this.#observing) return;
    if (entry?.pauseEnd) this.#closePause(entry.pauseEnd.at, entry.pauseEnd.how);
    this.#crossings(snap.playback.serverNow);
    this.#follow(snap, true, entry);
    this.#trackPause(snap);
  };

  #follow({ script, playback, settings }, markCurrent, { reenter, entryIndex } = {}) {
    const { block: index, anchorAt, anchorWord, playing, serverNow } = playback;
    const c = this.#current, blockId = script.blocks[index]?.id;
    const enteredIndex = entryIndex ?? index;
    if (markCurrent && (reenter || enteredIndex !== index || c?.scriptId !== script.id || c?.index !== index || c?.blockId !== blockId))
      this.#record(script, enteredIndex, serverNow);
    // Las siguientes comprobaciones siguen el cursor de reproducción, no la nota
    // seleccionada: cambiar un ajuste no marca otro bloque con la misma posición.
    this.#current = { scriptId: script.id, blockId, index };
    const stop = playing ? this.teleprompter.nextStop() : null;
    this.#plan = playing ? { script, next: index + 1, anchorAt, anchorWord, wpm: settings.wpm, stop: stop.at,
      // una pausa que cierra un bloque retrasa la entrada en el siguiente, aunque compartan palabra
      last: stop.rest ? stop.block : Infinity, pause: stop.rest ? stop : null } : null;
    this.#schedule();
  }

  #nextAt() {
    const p = this.#plan, b = p?.script.blocks[p.next];
    if (!b || b.start > p.stop || (b.start === p.stop && p.next > p.last)) return Infinity;
    return p.anchorAt + Math.ceil((b.start - p.anchorWord) * 60000 / p.wpm);
  }

  #crossings(until) {
    for (let at = this.#nextAt(); at <= until; at = this.#nextAt()) {
      const p = this.#plan;
      this.#record(p.script, p.next++, at);
    }
  }

  #schedule() {
    this.cancel(this.#timer); this.#timer = null;
    const at = this.#nextAt();
    if (!Number.isFinite(at)) return;
    this.#timer = this.schedule(() => {
      this.#crossings(this.now());
      this.#schedule();
    }, Math.max(0, at - this.now()));
    this.#timer.unref?.();
  }

  #suspend(at) {
    // si ya se había llegado a una pausa y su aviso viene de camino, también cuenta
    const p = this.#plan, reached = p?.pause ? p.anchorAt + Math.ceil((p.stop - p.anchorWord) * 60000 / p.wpm) : Infinity;
    const ends = p?.pause?.free ? Infinity : reached + p?.pause?.ms;
    if (!this.#pause && reached < at && ends > this.#since) {
      this.#openPause(p.script, p.pause, reached);
      this.#pauseEndsAt = ends;
    }
    if (this.#pauseEndsAt <= at) this.#closePause(this.#pauseEndsAt, 'auto');   // ya había acabado, aunque su aviso llegue tarde
    this.#closePause(at, 'cut');
    this.#crossings(at - 1); // la frontera exacta del cambio de estado ya no es grabación confirmada
    this.#plan = this.#current = null;
    this.#schedule();
  }
}
