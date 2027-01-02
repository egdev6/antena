// Teleprompter: guiones por bloques que avanzan solos a X palabras por minuto.
// Solo lo ves tú (monitor junto a la cámara o escena de Meld que no se emite): /widget/teleprompter.
//
// El servidor es la fuente de verdad del avance para que la ventana, el panel, el Stream Deck
// y el MCP vayan a la vez. No se emite un tick por frame: se manda un «ancla» y cada pantalla
// calcula la posición con su reloj (corrigiendo el desfase con serverNow):
//     palabra = anchorWord + max(0, ahora − anchorAt) / 60000 × wpm
// anchorAt puede estar en el futuro: es la cuenta atrás al empezar.
// Lo que va entre [corchetes] son notas: se ven en amarillo, no se leen y no gastan tiempo.
// Con «Pausar en los [corchetes]» el avance se para justo antes de cada nota.
// [CALLA 2,4 s: suena el timbre] es una pausa con duración: el avance se para ese tiempo y sigue solo.
// [MIRA: izquierda, la tetera | 72 38 19 61] dice además qué sitio del vídeo ocupará, en tanto por ciento. También en [GESTO] y en [CALLA].
// [LIBRE: idea] es un hueco libre: se para sin límite hasta el botón de empezar o parar, que sigue al momento.
import { EventEmitter } from 'node:events';

export const DEFAULT_TELEPROMPTER = {
  activeId: 'ejemplo',
  wpm: 140,
  size: 30,
  mirror: false,
  line: true,
  pauseAtNotes: false,
  countdownSec: 3,
  lookSec: 1.5,
  scripts: [{
    id: 'ejemplo', title: 'Guion de ejemplo',
    blocks: [
      { id: 'b1', title: 'Saludo', text: '¡Muy buenas a todos y bienvenidos al directo! Hoy seguimos construyendo criterio.\n[Saluda al chat por su nombre]' },
      { id: 'b2', title: 'Tema del día', text: 'Lo que vamos a ver hoy es cómo organizar el proyecto para que crezca sin dolor.\n\nEmpezamos por la estructura de carpetas y luego pasamos a los tests.\n[PAUSA · enseñar el repositorio en pantalla]' },
      { id: 'b3', title: 'Cierre', text: 'Y hasta aquí el directo de hoy. Nos vemos el miércoles que viene a las siete. ¡Os esperamos!' },
    ],
  }],
};

export const TP_LIMITS = { wpm: [60, 300], size: [14, 72], countdownSec: [0, 10], lookSec: [0, 5] };
// Tope de tamaño total de los guiones, en bytes de JSON. Declarado también en el esquema de
// configuración (src/config-schema.mjs) y por debajo del límite de cuerpo de 2e6 de readBody
// (src/server.mjs): así un PUT de guiones nunca llega a truncarse por el cuerpo.
export const TELEPROMPTER_SCRIPTS_MAX_BYTES = 1_000_000;
// Tope de bloques por guion (un bloque por clic de la presentación: 100–200 en un vídeo).
// Si se supera, crear/editar devuelven 400: nunca se recorta en silencio.
export const TELEPROMPTER_MAX_BLOCKS = 500;
export const VIDEO_SCRIPT_FORMAT = 'video-grabado/1';
export const VIDEO_BLOCK_TYPES = ['presentacion', 'explicacion', 'demo'];
export const VIDEO_TRANSITIONS = ['suave', 'fuerte', 'marca'];
export const VIDEO_PANEL_TEMPLATES = ['flujo', 'tabla', 'checklist', 'codigo', 'cifra', 'antes-despues', 'linea-tiempo', 'callout']
  .map(name => 'largo/' + name);
const VIDEO_BLOCK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VIDEO_SLIDE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*\.c(?:0|[1-9][0-9]*)$/;
const VIDEO_DECK_ID = /^[a-z0-9-]+\/[a-z0-9-]+$/;
const VIDEO_CLIP_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VIDEO_CHAPTER_TITLE = /^.{1,48}$/su;
const VIDEO_BLOCK_FIELDS = ['tipo', 'diapositiva', 'paneles', 'transicion'];
const videoScriptFields = script => script?.formato === VIDEO_SCRIPT_FORMAT
  ? { formato: script.formato, ...(script.deck !== undefined && { deck: script.deck }) }
  : {};

export function teleprompterScriptsSize(scripts) {
  const json = JSON.stringify(scripts);
  // Guiones antiguos: el límite histórico cuenta unidades UTF-16. En el formato
  // nuevo cuentan los bytes UTF-8 reales, incluido el contenido opaco de los paneles.
  return scripts.some(s => s?.formato === VIDEO_SCRIPT_FORMAT) ? Buffer.byteLength(json) : json.length;
}

const clamp = (v, [a, b]) => Math.min(b, Math.max(a, v));
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const httpErr = (status, message) => Object.assign(new Error(message), { status });

/**
 * Caja en el vídeo detrás de la barra de una mirada, un gesto o una pausa: izquierda, arriba, ancho y alto, en % de la pantalla.
 * Devuelve la nota sin ella y la caja, o sin box si los números no valen. Una barra seguida de palabras es texto normal.
 */
function splitBox(note) {
  const bar = note.lastIndexOf('|'), tail = note.slice(bar + 1).trim();
  if (bar < 0 || !/^[\d.,%+-]+(?:\s+[\d.,%+-]+)+$/.test(tail)) return { text: note };
  const text = note.slice(0, bar).trimEnd(), parts = tail.split(/\s+/), box = parts.map(p => (/^\d{1,3}(?:[.,]\d+)?%?$/.test(p) ? parseFloat(p.replace(',', '.')) : NaN));
  const [x, y, w, h] = box;
  return box.length === 4 && w > 0 && h > 0 && x < 100 && y < 100 && x + w <= 100.01 && y + h <= 100.01 ? { text, box } : { text };
}

const PAUSE = /^calla\s+(\d{1,3}(?:[.,]\d{1,3})?)\s*s(?:eg(?:undos?)?)?\s*(?::\s*(.*))?$/isu;
const PAUSE_MAX_MS = 600_000;
/** «CALLA 2,4 s: suena el timbre» → { ms, text }. Sin una duración válida es una nota normal: null. */
function timedPause(note) {
  const { text: body, box } = splitBox(note);
  const [, seconds, text = ''] = PAUSE.exec(body) || [];
  const ms = seconds ? Math.round(Number(seconds.replace(',', '.')) * 1000) : 0;
  return ms > 0 && ms <= PAUSE_MAX_MS ? { ms, text: text.trim(), ...(box && { box }) } : null;
}
/** La caja de una mirada o un gesto; su texto no cambia, lo pinta la ventana. */
function gazeBox(note) {
  const { box } = /^(?:mira|gesto)\s*:/iu.test(note) ? splitBox(note) : {};
  return box ? { box } : null;
}

const FREE = /^libre\s*:\s*(\S.*)$/isu;
/** «LIBRE: idea» → { free, text }. Sin idea es una nota normal: null. */
function freeSlot(note) {
  const text = FREE.exec(splitBox(note).text)?.[1];
  return text ? { free: true, text } : null;
}

/**
 * Trocea el texto de un bloque. Tokens:
 *   { w: 'palabra', i: n }   palabra que se lee (i = índice global)
 *   { note: 'texto', at: n } nota entre corchetes (at = índice de la palabra que la sigue);
 *                            con ms y text si es una pausa con duración; con free y text si es un hueco libre;
 *                            con box si dice qué sitio ocupará en el vídeo
 *   { br: 1 } salto de línea · { br: 2 } párrafo nuevo
 */
export function tokenize(text = '', start = 0) {
  const out = [];
  let i = start;
  const src = String(text).replace(/\r\n?/g, '\n');
  const re = /\[([^\]]*)\]|(\n\s*\n)|(\n)|([^\s[]+)/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1] !== undefined) { const t = m[1].trim(); if (t) out.push({ note: t, at: i, ...(timedPause(t) ?? freeSlot(t) ?? gazeBox(t)) }); }
    else if (m[2]) out.push({ br: 2 });
    else if (m[3]) out.push({ br: 1 });
    else out.push({ w: m[4], i: i++ });
  }
  return { tokens: out, end: i };
}

/** Guion listo para pintar: bloques troceados con su índice de inicio y total de palabras. */
export function compile(script) {
  let at = 0;
  const video = videoScriptFields(script);
  const blocks = (script?.blocks || []).map(b => {
    const { tokens, end } = tokenize(b.text, at);
    const block = { id: b.id, title: b.title || '', text: b.text ?? '', start: at, words: end - at, tokens,
      ...(video.formato && videoBlockFields(b, { playback: true })) };
    at = end;
    return block;
  });
  const notes = blocks.flatMap(b => b.tokens.filter(t => t.note && !t.ms && !t.free).map(t => t.at));
  const pauses = blocks.flatMap((b, block) => b.tokens.filter(t => t.ms || t.free)
    .map(({ at, ms = null, text, free }) => ({ at, ms, text, block, ...(free && { free }) })));
  return { id: script?.id || null, title: script?.title || '', blocks, total: at, notes, ...(pauses.length && { pauses }), ...video };
}

/**
 * Paradas del avance en orden de lectura: las pausas (con duración o libres, rest: true) y, como mucho una por palabra, las
 * notas normales. La posición no basta para saber cuál toca: el final de un bloque y el principio del
 * siguiente comparten palabra, y una pausa ya hecha sigue estando en la palabra actual.
 */
function stopsOf(script) {
  const stops = [];
  let index = 0;
  script.blocks.forEach((b, block) => b.tokens.forEach(t => {
    if (t.ms || t.free) stops.push({ at: t.at, block, rest: true, ms: t.ms, free: !!t.free, text: t.text, index: index++ });
    else if (t.note && !stops.some(s => s.at === t.at && !s.rest)) stops.push({ at: t.at, block });
  }));
  return stops;
}
const EPS = 1e-6;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const issue = (path, reason) => ({ path, reason });
const blockText = block => String(block?.text ?? '').slice(0, 20000);
const tooManyBlocks = blocks => `El guion tiene ${blocks.length} bloques: el máximo es ${TELEPROMPTER_MAX_BLOCKS}`;
const videoBlockFields = (block, { playback = false } = {}) => {
  // El snapshot no envía paneles opacos por SSE ni añade los metadatos anteriores.
  const fields = [...(playback ? [] : VIDEO_BLOCK_FIELDS), ...(block.tipo === 'demo' ? ['pantalla', 'inicio_s'] : []), 'capitulo'];
  return structuredClone(Object.fromEntries(fields.filter(key => Object.hasOwn(block, key)).map(key => [key, block[key]])));
};

function videoBlockError(block, i, ids) {
  const path = `blocks.${i}`;
  if (typeof block?.id !== 'string' || !VIDEO_BLOCK_ID.test(block.id))
    return issue(path + '.id', 'se esperaba un id estable (1–40 caracteres: minúsculas, números o guiones)');
  if (ids.has(block.id)) return issue(path + '.id', 'id de bloque repetido');
  ids.add(block.id);
  if (!VIDEO_BLOCK_TYPES.includes(block.tipo)) return issue(path + '.tipo', 'se esperaba presentacion, explicacion o demo');
  if (block.tipo === 'presentacion') {
    if (typeof block.diapositiva !== 'string' || !block.diapositiva.trim())
      return issue(path + '.diapositiva', 'se requiere un id de diapositiva');
    if (!VIDEO_SLIDE_ID.test(block.diapositiva))
      return issue(path + '.diapositiva', 'se esperaba un id de diapositiva <id>.c<N>');
    if (Object.hasOwn(block, 'paneles')) return issue(path + '.paneles', 'solo en explicacion'); // mensaje histórico de presentacion
  } else {
    if (Object.hasOwn(block, 'diapositiva')) return issue(path + '.diapositiva', 'solo en presentacion');
    if (block.tipo === 'demo') {
      if (typeof block.pantalla !== 'string' || !VIDEO_CLIP_ID.test(block.pantalla))
        return issue(path + '.pantalla', 'se esperaba un id de clip en kebab-case (minúsculas, números y guiones)');
      if (Object.hasOwn(block, 'inicio_s') && (!Number.isFinite(block.inicio_s) || block.inicio_s < 0))
        return issue(path + '.inicio_s', 'se esperaba un número finito mayor o igual que 0');
    }
    if (Object.hasOwn(block, 'paneles')) {
      if (!Array.isArray(block.paneles)) return issue(path + '.paneles', 'se esperaba una lista');
      const text = blockText(block);
      for (const [j, panel] of block.paneles.entries()) {
        const panelPath = `${path}.paneles.${j}`;
        if (!object(panel)) return issue(panelPath, 'se esperaba un objeto');
        if (!VIDEO_PANEL_TEMPLATES.includes(panel.plantilla))
          return issue(panelPath + '.plantilla', 'se esperaba un id de plantilla de Montaje');
        if (typeof panel.clave !== 'string' || !panel.clave.trim() || !text.includes(panel.clave))
          return issue(panelPath + '.clave', 'se esperaba una palabra o frase literal del texto');
        if (!object(panel.contenido)) return issue(panelPath + '.contenido', 'se esperaba un objeto');
      }
    }
  }
  if ((i > 0 || Object.hasOwn(block, 'transicion')) && !VIDEO_TRANSITIONS.includes(block.transicion))
    return issue(path + '.transicion', 'se esperaba suave, fuerte o marca');
  return null;
}

function videoChapterError(chapter, path) {
  if (!object(chapter)) return issue(path, 'se esperaba un objeto');
  const { numero, total, titulo } = chapter;
  if (!Number.isInteger(numero) || numero < 1 || numero > 99)
    return issue(path + '.numero', 'se esperaba un entero entre 1 y 99');
  if (!Number.isInteger(total) || total < 2 || total > 12)
    return issue(path + '.total', 'se esperaba un entero entre 2 y 12');
  if (numero > total) return issue(path + '.numero', 'no puede superar el total de capítulos');
  const trimmed = typeof titulo === 'string' && titulo.trim();
  if (!trimmed || !VIDEO_CHAPTER_TITLE.test(titulo) || trimmed.split(/\s+/).length > 6)
    return issue(path + '.titulo', 'se esperaba un título no vacío de hasta 48 caracteres y 6 palabras');
  return null;
}

// El CRUD y la configuración genérica validan el mismo guion completo antes de guardar.
export function videoScriptError(script) {
  const formato = script?.formato;
  if (formato === undefined) return null;
  if (formato !== VIDEO_SCRIPT_FORMAT) return issue('formato', `se esperaba ${VIDEO_SCRIPT_FORMAT}`);
  const { blocks, deck } = script;
  if (!Array.isArray(blocks)) return issue('blocks', 'se esperaba una lista');
  if (blocks.length > TELEPROMPTER_MAX_BLOCKS) return issue('blocks', tooManyBlocks(blocks));
  const ids = new Set();
  let chapterCount = 0, chapterTotal;
  for (const [i, block] of blocks.entries()) {
    const error = videoBlockError(block, i, ids);
    if (error) return error;
    if (!Object.hasOwn(block, 'capitulo')) continue;
    const path = `blocks.${i}.capitulo`;
    const chapterError = videoChapterError(block.capitulo, path);
    if (chapterError) return chapterError;
    const { numero, total } = block.capitulo;
    if (numero !== chapterCount + 1)
      return issue(path + '.numero', `se esperaba el capítulo ${chapterCount + 1}`);
    chapterTotal ??= total;
    if (total !== chapterTotal)
      return issue(path + '.total', `debe coincidir con el total de capítulos (${chapterTotal})`);
    chapterCount++;
  }
  if (chapterTotal !== undefined && chapterCount !== chapterTotal)
    return issue('blocks', `se esperaban ${chapterTotal} capítulos, se ${chapterCount === 1 ? 'encontró' : 'encontraron'} ${chapterCount}`);
  if (deck === undefined && blocks.some(block => block.tipo === 'presentacion'))
    return issue('deck', 'se requiere un deck para bloques presentacion');
  if (deck !== undefined && (typeof deck !== 'string' || !VIDEO_DECK_ID.test(deck)))
    return issue('deck', 'se esperaba un deck <serie>/<slug> (minúsculas, números o guiones)');
  return null;
}

function cleanScript(s = {}, prev = {}) {
  const formato = s.formato === undefined ? prev.formato : s.formato;
  const supplied = Array.isArray(s.blocks) || (formato !== undefined && s.blocks !== undefined);
  const blocks = supplied ? s.blocks : prev.blocks || [];
  if (Array.isArray(blocks) && blocks.length > TELEPROMPTER_MAX_BLOCKS) throw httpErr(400, tooManyBlocks(blocks));
  const video = { formato, deck: s.deck === undefined ? prev.deck : s.deck };
  const error = videoScriptError({ ...video, blocks });
  if (error) throw httpErr(400, `Guion de vídeo no válido: ${error.path}: ${error.reason}`);
  return {
    id: prev.id || String(s.id || uid('g')).slice(0, 40),
    title: String(s.title ?? prev.title ?? 'Guion sin título').slice(0, 120) || 'Guion sin título',
    ...videoScriptFields(video),
    blocks: blocks.map((b, i) => ({
      id: formato ? b.id : String(b?.id || uid('b')).slice(0, 40),
      title: String(b?.title ?? `Bloque ${i + 1}`).slice(0, 120),
      text: blockText(b),
      ...(formato && videoBlockFields(b)),
    })),
  };
}

export class Teleprompter extends EventEmitter {
  constructor({ store, log = () => {}, now = Date.now, setTimeout: schedule = setTimeout, clearTimeout: cancel = clearTimeout } = {}) {
    super();
    this.store = store; this.log = log; this.now = now; this.schedule = schedule; this.cancel = cancel;
    this.play = { playing: false, anchorWord: 0, anchorAt: 0 };   // y pause { stop, startedAt, endsAt, held } durante una pausa
    this.cursor = 0;     // primera parada que aún no se ha hecho
    this.entered = 0;    // palabra a la que se saltó: sus notas normales no paran
    this.pauseEnd = null;
    this.timer = null;
    this.compiled = null;
    this.revision = 0;   // sube al cambiar guiones o el activo: invalida el guion compilado sin comparar JSON
  }

  get cfg() {
    const c = this.store.config.teleprompter || {};
    return { ...DEFAULT_TELEPROMPTER, ...c, scripts: Array.isArray(c.scripts) ? c.scripts : DEFAULT_TELEPROMPTER.scripts };
  }
  #ensure() {
    const c = this.store.config;
    c.teleprompter = { ...DEFAULT_TELEPROMPTER, ...(c.teleprompter || {}) };
    if (!Array.isArray(c.teleprompter.scripts)) c.teleprompter.scripts = structuredClone(DEFAULT_TELEPROMPTER.scripts);
    return c.teleprompter;
  }
  #save() {
    this.compiled = null;
    return Promise.resolve().then(() => this.store.save('teleprompter')).catch(err => this.log('[teleprompter] no se pudo guardar:', err?.message || err));
  }

  #checkSize(scripts) {
    if (teleprompterScriptsSize(scripts) > TELEPROMPTER_SCRIPTS_MAX_BYTES) {
      throw httpErr(400, `Los guiones ocupan demasiado: el tope total es ${TELEPROMPTER_SCRIPTS_MAX_BYTES} bytes`);
    }
  }

  active() {
    const c = this.cfg;
    return c.scripts.find(s => s.id === c.activeId) || c.scripts[0] || null;
  }
  script() {
    const a = this.active();
    if (!this.compiled || this.compiled.rev !== this.revision) this.compiled = { rev: this.revision, value: compile(a) };
    return this.compiled.value;
  }
  #stops() { const script = this.script(); return this.compiled.stops ??= stopsOf(script); }

  /** Palabra actual (con decimales). */
  position(now = this.now()) {
    const p = this.play;
    if (!p.playing) return p.anchorWord;
    const pos = p.anchorWord + Math.max(0, now - p.anchorAt) / 60000 * this.cfg.wpm;
    // una pausa con duración es un tope aunque el temporizador despierte tarde
    const pause = this.#nextPause();
    return Math.min(pos, pause ? pause.at : this.script().total);
  }
  #nextPause() { return this.#stops().find((s, i) => i >= this.cursor && s.rest && s.at >= this.play.anchorWord - EPS); }
  blockIndex(pos = this.position()) {
    const blocks = this.script().blocks;
    let k = 0;
    for (let i = 0; i < blocks.length; i++) if (blocks[i].start <= pos + 1e-6) k = i;
    return k;
  }
  /** El bloque actual; una pausa que cierra un bloque aún es de ese bloque, no del siguiente. */
  #block(pos) {
    const k = this.blockIndex(pos);
    const pause = this.play.pause?.stop ?? this.#nextPause();
    return pause && Math.abs(pause.at - pos) < EPS && pause.block < k ? pause.block : k;
  }
  /** Siguiente parada: una pausa, una nota si se pide parar en ellas, o el final. */
  nextStop() {
    // desde el ancla, no desde la posición: si el temporizador despierta tarde, la parada pendiente no se pierde
    const from = this.play.anchorWord, stops = this.#stops(), total = this.script().total, holds = this.cfg.pauseAtNotes;
    const i = stops.findIndex((s, k) => k >= this.cursor && s.at >= from - EPS && (s.rest ||
      (holds && s.at < total && (s.at > from + EPS || (s.at !== this.entered && stops[k - 1]?.rest && stops[k - 1].at === s.at)))));
    return i < 0 ? { at: total, i: stops.length } : { ...stops[i], i };
  }

  // ---------- control ----------
  #anchor(word, playing, { delayMs = 0, reenter = false, entryIndex, jump = true, past = false } = {}) {
    const total = this.script().total, stops = this.#stops();
    const anchorWord = Math.max(0, Math.min(total, word));
    if (jump) {
      // las pausas de la palabra de llegada cuentan, salvo las que cierran un bloque anterior
      const block = entryIndex ?? (anchorWord > 0 ? this.blockIndex(anchorWord) : 0);   // en la palabra 0, desde el primer bloque
      const first = past ? -1 : stops.findIndex(s => s.at >= anchorWord - EPS && s.block >= block);
      this.cursor = first < 0 ? stops.length : first;
      this.entered = anchorWord;
    }
    this.#leavePause('skip');
    this.play = { playing: !!playing && (total > 0 || stops.some(s => s.rest)), anchorWord, anchorAt: this.now() + delayMs };
    this.#pauseHere();
    this.#schedule();
    this.#changed({ reenter, entryIndex });
  }
  /** Cierra la pausa en curso: how = auto (acabó), manual (con el botón), skip (se saltó) o cut (ya no existe). */
  #leavePause(how, at = this.now()) {
    if (!this.play.pause) return;
    this.pauseEnd = { at, how };
    const { pause, ...play } = this.play;
    this.play = play;
  }
  /** Si el avance ya está en una pausa pendiente, empieza en el mismo cambio. */
  #pauseHere() {
    const p = this.play;
    if (!p.playing || p.pause || p.anchorAt > this.now()) return;
    const next = this.nextStop();
    if (next.rest && next.at <= p.anchorWord + EPS) this.#startPause(next, p.anchorAt);
  }
  #startPause({ i, ...stop }, startedAt) {
    const { at, ms, free } = stop;
    this.cursor = i + 1;
    // un hueco libre nace en espera: solo sale de él el botón, o moverse por el guion
    const pause = { stop, startedAt, endsAt: free ? null : startedAt + ms, held: free };
    this.play = { playing: !free, anchorWord: at, anchorAt: pause.endsAt ?? startedAt, pause };
  }
  #schedule() {
    this.cancel(this.timer); this.timer = null;
    const p = this.play;
    if (!p.playing) return;
    const later = (fn, ms) => {
      this.timer = this.schedule(() => { this.timer = null; fn(); }, Math.max(0, Math.ceil(ms)));
      this.timer.unref?.();
    };
    if (p.pause) {
      later(() => {
        this.#leavePause('auto', p.pause.endsAt);   // el ancla ya estaba puesta en el final: no hay deriva
        this.#schedule();
        this.#changed();
      }, p.pause.endsAt - this.now());
      return;
    }
    const from = this.position();
    const stop = this.nextStop();
    const startAt = Math.max(this.now(), p.anchorAt);
    const ms = Math.max(0, startAt - this.now()) + (stop.at - from) / this.cfg.wpm * 60000;
    later(() => {
      if (stop.rest) {
        // hora en que se llegó a la palabra, no la del temporizador
        this.#startPause(stop, Math.min(this.now(), this.play.anchorAt + Math.ceil((stop.at - this.play.anchorWord) / this.cfg.wpm * 60000)));
        this.#schedule();
      } else {
        this.cursor = Math.max(this.cursor, stop.i + 1);
        this.play = { playing: false, anchorWord: stop.at, anchorAt: this.now() };
      }
      this.#changed();
    }, ms);
  }
  // La entrada elegida es interna: si dos bloques comparten palabra de inicio,
  // la marca identifica el elegido sin modificar el cursor que reciben los lectores.
  #changed(entry = {}) {
    const pauseEnd = this.pauseEnd; this.pauseEnd = null;
    this.emit('change', this.snapshot(), pauseEnd ? { ...entry, pauseEnd } : entry);
  }

  control(action, arg) {
    const pos = this.position();
    const sc = this.script();
    const c = this.cfg;
    switch (action) {
      case 'play': {
        if (this.play.playing) return this.snapshot();
        if (this.play.pause) {   // pausa dejada con el botón: sigue al momento, sin la cuenta atrás de arranque
          this.#leavePause('manual');
          this.play = { playing: true, anchorWord: this.play.anchorWord, anchorAt: this.now() };
          this.#pauseHere(); this.#schedule(); this.#changed();
          break;
        }
        // en el final solo se vuelve al principio si no queda ahí una pausa por hacer
        const restart = pos >= sc.total && !this.#nextPause();
        this.#anchor(restart ? 0 : pos, true, { delayMs: (Number(c.countdownSec) || 0) * 1000, jump: restart,
          reenter: restart && sc.total > 0, entryIndex: restart && sc.total > 0 ? 0 : undefined });
        break;
      }
      case 'pause': {
        if (!this.play.pause) { this.#anchor(pos, false, { jump: false }); break; }
        if (this.play.pause.held) break;
        this.play = { ...this.play, playing: false, anchorAt: this.now(), pause: { ...this.play.pause, held: true } };
        this.#schedule(); this.#changed();
        break;
      }
      case 'toggle': return this.control(this.play.playing ? 'pause' : 'play');
      case 'reset': this.#anchor(0, false, { reenter: true, entryIndex: 0 }); break;
      case 'next': {
        const i = this.#block(pos) + 1, b = sc.blocks[i];
        this.#anchor(b ? b.start : sc.total, this.play.playing, { entryIndex: b ? i : undefined, past: !b }); break;
      }
      case 'prev': {
        const i = this.#block(pos);
        const cur = sc.blocks[i];
        // a mitad de bloque, primero vuelve a su principio
        const restart = !!cur && pos - cur.start > 2;
        const entryIndex = restart ? i : Math.max(0, i - 1);
        this.#anchor(sc.blocks[entryIndex]?.start ?? 0, this.play.playing, { reenter: restart, entryIndex }); break;
      }
      case 'block': {
        const found = sc.blocks.findIndex(x => x.id === arg);
        const entryIndex = found < 0 ? Number(arg) : found;
        const b = sc.blocks[entryIndex];
        if (!b) throw httpErr(404, `No existe el bloque «${arg}»`);
        this.#anchor(b.start, this.play.playing, { reenter: true, entryIndex }); break;
      }
      case 'seek': {
        const target = Math.max(0, Number(arg) || 0);
        const reenter = target < pos && target === sc.blocks[this.blockIndex(pos)]?.start;
        this.#anchor(target, this.play.playing, { reenter }); break;
      }
      case 'faster': case 'slower': {
        const step = action === 'faster' ? 10 : -10;
        this.settings({ wpm: c.wpm + step });
        break;
      }
      default: throw httpErr(400, `Acción desconocida: ${action}. Acciones: play, pause, toggle, reset, next, prev, block, seek, faster, slower`);
    }
    return this.snapshot();
  }

  // ---------- ajustes y guiones ----------
  settings(patch = {}) {
    const lookSec = patch.lookSec === undefined ? null : Number(patch.lookSec);
    if (lookSec !== null && !Number.isFinite(lookSec)) throw httpErr(400, 'lookSec tiene que ser un número');
    const pos = this.position();
    const t = this.#ensure();
    const num = (k) => { if (patch[k] !== undefined) { const v = Number(patch[k]); if (!Number.isFinite(v)) throw httpErr(400, `${k} tiene que ser un número`); t[k] = Math.round(clamp(v, TP_LIMITS[k])); } };
    num('wpm'); num('size'); num('countdownSec');
    if (lookSec !== null) t.lookSec = Math.round(clamp(lookSec, TP_LIMITS.lookSec) * 10) / 10;   // cuánto antes de su palabra sale el plano de una mirada
    for (const k of ['mirror', 'line', 'pauseAtNotes']) if (patch[k] !== undefined) t[k] = !!patch[k];
    if (patch.monitor !== undefined) t.monitor = String(patch.monitor || '').slice(0, 200);   // app de escritorio: pantalla donde abrirlo
    this.#save();
    // re-ancla para que el cambio de velocidad no salte de sitio
    if (this.play.playing) this.play = { ...this.play, anchorWord: pos, anchorAt: Math.max(this.now(), this.play.anchorAt) };
    this.#schedule();
    this.#changed();
    return this.snapshot();
  }

  select(id) {
    const t = this.#ensure();
    if (!t.scripts.some(s => s.id === id)) throw httpErr(404, `No existe el guion «${id}»`);
    t.activeId = id;
    this.revision++;
    this.#save();
    this.#anchor(0, false, { reenter: true, entryIndex: 0 });
    return this.snapshot();
  }

  createScript(data = {}) {
    const { scripts } = this.cfg;
    if (scripts.length >= 50) throw httpErr(400, 'Como mucho 50 guiones');
    const s = cleanScript({ title: 'Nuevo guion', blocks: [{ title: 'Bloque 1', text: '' }], ...data, id: undefined });
    this.#checkSize(scripts.concat(s));   // valida antes de tocar la configuración
    const t = this.#ensure();
    t.scripts.push(s);
    if (data.select !== false) t.activeId = s.id;
    this.revision++;
    this.#save();
    this.#anchor(0, false);
    return { script: s, ...this.snapshot() };
  }

  /** Un guion con sus bloques, para editarlo sin tener que activarlo. */
  getScript(id) {
    const s = this.cfg.scripts.find(x => x.id === id);
    if (!s) throw httpErr(404, `No existe el guion «${id}»`);
    const video = videoScriptFields(s);
    return {
      id: s.id, title: s.title, ...video,
      blocks: (s.blocks || []).map(b => ({ id: b.id, title: b.title, text: b.text,
        ...(video.formato && videoBlockFields(b)) })),
    };
  }

  updateScript(id, data = {}) {
    const { scripts } = this.cfg;
    const i = scripts.findIndex(s => s.id === id);
    if (i < 0) throw httpErr(404, `No existe el guion «${id}»`);
    const siguiente = scripts.slice(); siguiente[i] = cleanScript(data, scripts[i]);
    this.#checkSize(siguiente);
    const pos = this.position(), before = this.#stops(), pause = this.play.pause;
    // lo que ya se hizo en la palabra actual: pausas (también la que está en curso) y la nota normal
    const here = list => list.filter(s => Math.abs(s.at - pos) < EPS);
    const key = s => (s.rest ? JSON.stringify([s.block, s.ms ?? 'libre', s.text]) : 'nota');
    const done = here(before.slice(0, this.cursor)).map(key);
    const t = this.#ensure();
    t.scripts[i] = siguiente[i];
    this.revision++;
    this.#save();
    if (t.activeId === id) {
      // cada parada se empareja con su igual en el texto nuevo; dos idénticas, en orden
      const stops = this.#stops(), kept = here(stops).filter(s => {
        const k = done.indexOf(key(s));
        if (k >= 0) done.splice(k, 1);
        return k >= 0;
      });
      const running = pause && kept.findLast(s => key(s) === key(pause.stop));
      const first = kept.length ? stops.indexOf(kept.at(-1)) + 1 : stops.findIndex(s => s.at >= pos - EPS);
      this.cursor = first < 0 ? stops.length : first;
      if (running) {
        this.play = { ...this.play, pause: { ...pause, stop: running } };   // sigue igual en el texto nuevo
        this.#schedule(); this.#changed();
      } else {
        this.#leavePause('cut');
        this.#anchor(Math.min(pos, this.script().total), this.play.playing, { jump: false });
      }
    }
    else this.#changed();
    return this.snapshot();
  }

  deleteScript(id) {
    const t = this.#ensure();
    const i = t.scripts.findIndex(s => s.id === id);
    if (i < 0) throw httpErr(404, `No existe el guion «${id}»`);
    t.scripts.splice(i, 1);
    this.revision++;
    if (t.activeId === id) { t.activeId = t.scripts[0]?.id || null; this.#save(); this.#anchor(0, false); }
    else { this.#save(); this.#changed(); }
    return this.snapshot();
  }

  stop() { this.cancel(this.timer); this.timer = null; }

  snapshot() {
    const c = this.cfg;
    const sc = this.script();
    const pos = this.position();
    const { pause } = this.play, stops = sc.pauses && this.#stops();
    return {
      settings: { wpm: c.wpm, size: c.size, mirror: !!c.mirror, line: c.line !== false, pauseAtNotes: !!c.pauseAtNotes, countdownSec: c.countdownSec, lookSec: c.lookSec, monitor: c.monitor || '' },
      activeId: sc.id,
      scripts: c.scripts.map(s => ({ id: s.id, title: s.title })),
      script: sc,
      playback: { playing: this.play.playing, anchorWord: this.play.anchorWord, anchorAt: this.play.anchorAt, position: pos, block: this.#block(pos), serverNow: this.now(),
        // solo si el guion tiene pausas con duración: la siguiente pendiente y, si hay una en curso, cuándo acaba
        ...(stops && { nextPause: stops.find((s, i) => i >= this.cursor && s.rest)?.index ?? null }),
        ...(pause && { pause: { index: pause.stop.index, startedAt: pause.startedAt, endsAt: pause.endsAt, held: pause.held, ...(pause.stop.free && { free: true }) } }) },
    };
  }
}
