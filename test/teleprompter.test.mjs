// Teleprompter: troceado del guion, avance por ancla, paradas en notas y control.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Teleprompter, tokenize, compile, DEFAULT_TELEPROMPTER } from '../src/teleprompter.mjs';
import { FORMATO, recordedScript } from './helpers/recorded-script.mjs';

function setup(tp = {}) {
  let t = 5_000_000;
  const store = { config: { teleprompter: { ...structuredClone(DEFAULT_TELEPROMPTER), countdownSec: 0, ...tp } }, save() {} };
  const T = new Teleprompter({ store, now: () => t });
  return { T, store, advance: ms => { t += ms; } };
}
const script = { id: 'g', title: 'G', blocks: [
  { id: 'a', title: 'Uno', text: 'uno dos tres cuatro' },
  { id: 'b', title: 'Dos', text: 'cinco seis [nota aquí] siete\n\nocho' },
  { id: 'c', title: 'Tres', text: 'nueve diez' },
] };

test('tokenize: palabras, notas entre corchetes y saltos', () => {
  const { tokens, end } = tokenize('hola [mira a cámara] mundo\nadiós\n\nfin', 10);
  assert.equal(end, 14);
  assert.deepEqual(tokens, [{ w: 'hola', i: 10 }, { note: 'mira a cámara', at: 11 }, { w: 'mundo', i: 11 }, { br: 1 }, { w: 'adiós', i: 12 }, { br: 2 }, { w: 'fin', i: 13 }]);
});

test('compile: inicio de cada bloque, total y posiciones de las notas', () => {
  const c = compile(script);
  assert.deepEqual(c.blocks.map(b => [b.start, b.words]), [[0, 4], [4, 4], [8, 2]]);
  assert.equal(c.total, 10);
  assert.deepEqual(c.notes, [6]);
});

test('avance a wpm y cambio de velocidad sin saltos', () => {
  const { T, advance } = setup({ scripts: [script], activeId: 'g', wpm: 60 });
  T.control('play');
  advance(3000);
  assert.equal(Math.round(T.position()), 3);
  T.settings({ wpm: 120 });
  assert.equal(Math.round(T.position()), 3);
  advance(1000);
  assert.equal(Math.round(T.position()), 5);
  T.control('pause');
  advance(5000);
  assert.equal(Math.round(T.position()), 5);
  T.stop();
});

test('cuenta atrás: el ancla empieza en el futuro', () => {
  const { T, advance } = setup({ scripts: [script], activeId: 'g', wpm: 60, countdownSec: 3 });
  T.control('play');
  advance(2000);
  assert.equal(T.position(), 0);
  advance(2000);
  assert.equal(Math.round(T.position()), 1);
  T.stop();
});

test('bloques: siguiente, anterior (primero al inicio del bloque) y por id', () => {
  const { T } = setup({ scripts: [script], activeId: 'g' });
  assert.equal(T.control('next').playback.position, 4);
  assert.equal(T.control('next').playback.position, 8);
  assert.equal(T.control('prev').playback.position, 4);
  T.control('seek', 7);
  assert.equal(T.control('prev').playback.position, 4);   // a mitad: al principio del bloque
  assert.equal(T.control('block', 'c').playback.block, 2);
  assert.equal(T.control('reset').playback.position, 0);
  assert.throws(() => T.control('block', 'zz'), /No existe el bloque/);
  assert.throws(() => T.control('volar'), /Acción desconocida/);
});

test('several notes in a row at the start of a block are one single pause and never count as words', () => {
  const { T } = setup({ pauseAtNotes: true, activeId: 'n', scripts: [{ id: 'n', title: 'N', blocks: [
    { id: 'a', title: 'A', text: 'uno dos' },
    { id: 'b', title: 'B', text: '[VOZ: baja]\n[GESTO: manos]\n[MIRA: izquierda]\ntres cuatro' },
    { id: 'c', title: 'C', text: '[una nota] cinco' },
  ] }] });
  assert.deepEqual(T.script().blocks.map(b => b.words), [2, 2, 1]);
  const stops = [];
  for (let at = 0; at < 5;) { stops.push(at = T.nextStop().at); T.control('seek', at); }
  assert.deepEqual(stops, [2, 4, 5], 'three notes, one stop');
});

test('se para solo al final y, si se pide, antes de cada [nota]', async () => {
  const { T } = setup({ scripts: [script], activeId: 'g', wpm: 300, pauseAtNotes: true });
  // reloj real para el temporizador
  T.now = Date.now;
  T.control('play');
  await new Promise(r => setTimeout(r, 6 / 300 * 60000 + 150));
  assert.equal(T.play.playing, false);
  assert.equal(T.position(), 6);
  T.control('play');   // reanuda y ya no se para en la misma nota
  await new Promise(r => setTimeout(r, 4 / 300 * 60000 + 150));
  assert.equal(T.play.playing, false);
  assert.equal(T.position(), 10);
  T.stop();
});

test('guiones: crear, editar, elegir y borrar; ajustes acotados', () => {
  const { T, store } = setup();
  const r = T.createScript({ title: 'Directo', blocks: [{ title: 'Intro', text: 'hola a todos' }] });
  assert.equal(store.config.teleprompter.activeId, r.script.id);
  assert.equal(T.snapshot().script.total, 3);
  T.updateScript(r.script.id, { blocks: [{ title: 'Intro', text: 'hola' }, { title: 'Fin', text: 'adiós y gracias' }] });
  assert.equal(T.snapshot().script.blocks.length, 2);
  T.select('ejemplo');
  assert.equal(T.snapshot().activeId, 'ejemplo');
  T.deleteScript(r.script.id);
  assert.equal(T.snapshot().scripts.length, 1);
  assert.throws(() => T.select('nada'), /No existe el guion/);
  T.settings({ wpm: 9999, size: 1, mirror: 1 });
  assert.deepEqual([store.config.teleprompter.wpm, store.config.teleprompter.size, store.config.teleprompter.mirror], [300, 14, true]);
  assert.throws(() => T.settings({ wpm: 'rápido' }), /número/);
  T.control('faster');
  assert.equal(store.config.teleprompter.wpm, 300);
  T.control('slower');
  assert.equal(store.config.teleprompter.wpm, 290);
});

// ---------- correcciones de revisión (#143): difusión, contador de revisión y topes ----------

test('snapshot: la lista de guiones es solo {id,title} y el guion activo lleva el texto', () => {
  const { T } = setup();
  const snap = T.snapshot();
  assert.deepEqual(snap.scripts, snap.scripts.map(s => ({ id: s.id, title: s.title })));
  const activo = snap.scripts.find(s => s.id === snap.activeId);
  assert.ok(activo);
  // el texto crudo vive SOLO en el guion activo compilado (bloques con text)
  assert.ok(snap.script.blocks.every(b => typeof b.text === 'string'));
  T.createScript({ title: 'Otro', blocks: [{ title: 'X', text: 'palabra secreta' }] });
  const snap2 = T.snapshot();
  assert.ok(!JSON.stringify(snap2.scripts).includes('palabra secreta'));
  assert.ok(JSON.stringify(snap2.script).includes('palabra secreta'));
});

test('contador de revisión: editar el guion activo recompila sin clave JSON.stringify', () => {
  const { T } = setup();
  const r = T.createScript({ title: 'R', blocks: [{ title: 'A', text: 'uno dos tres' }] });
  const antes = T.snapshot().script.total;
  T.updateScript(r.script.id, { blocks: [{ title: 'A', text: 'uno dos tres cuatro cinco seis' }] });
  assert.equal(T.snapshot().script.total, antes + 3);
  assert.equal(typeof T.revision, 'number');
  const rev = T.revision;
  T.settings({ wpm: 100 });
  assert.equal(T.revision, rev);   // los ajustes no recompilan el guion
});

test('tope de tamaño total de guiones (create/update y esquema)', async () => {
  const { T } = setup();
  const GRANDE = 'x'.repeat(20000);   // cleanScript acota cada bloque a 20000 caracteres
  const { validatePatch } = await import('../src/config-schema.mjs');
  const mal = validatePatch({ teleprompter: { scripts: [{ id: 'g', title: 'G', blocks: [{ id: 'b', title: 'B', text: 'x'.repeat(1100000) }] }] } });
  assert.ok(mal.length, 'el esquema rechaza un solo guion que se pasa del tope total');
  const bien = validatePatch({ teleprompter: { scripts: [{ id: 'g', title: 'G', blocks: [{ id: 'b', title: 'B', text: 'hola' }] }] } });
  assert.deepEqual(bien, []);
  assert.throws(() => T.createScript({ title: 'Enorme', blocks: Array.from({ length: 60 }, (_, i) => ({ title: `B${i}`, text: GRANDE })) }), /demasiado/i);
});

test('createScript por encima del tope: 400 y la configuración queda intacta (sin guardar)', async () => {
  const saves = [];
  const store = { config: { teleprompter: structuredClone(DEFAULT_TELEPROMPTER) }, save(what) { saves.push(what); } };
  const T = new Teleprompter({ store });
  const antes = structuredClone(store.config.teleprompter.scripts);
  const GRANDE = 'x'.repeat(20000);
  assert.throws(() => T.createScript({ title: 'Enorme', blocks: Array.from({ length: 60 }, (_, i) => ({ title: `B${i}`, text: GRANDE })) }), err => err.status === 400);
  assert.deepEqual(store.config.teleprompter.scripts, antes, 'los guiones vivos no cambian');
  assert.deepEqual(saves, [], 'no se guarda nada');
});

test('S3/S6: edición parcial y lectura conservan los metadatos exactos y los ids límite', () => {
  const { T } = setup();
  const draft = recordedScript();
  // Los ids de 1 y 40 caracteres son válidos; editar no vuelve a generarlos.
  draft.blocks[2].id = '1' + '-'.repeat(39);
  const seed = structuredClone(draft.blocks[1].paneles[0]);
  draft.blocks[1].paneles = ['flujo', 'tabla', 'checklist', 'codigo', 'cifra', 'antes-despues', 'linea-tiempo', 'callout']
    .map(name => ({ ...seed, plantilla: 'largo/' + name }));
  draft.blocks[0].transicion = 'fuerte';
  T.createScript(draft);
  const id = T.snapshot().activeId;
  assert.deepEqual(T.getScript(id), { id, ...draft });
  T.updateScript(id, { title: 'Título editado' });
  assert.deepEqual(T.getScript(id), { id, ...draft, title: 'Título editado' });
  const blocks = [draft.blocks[0], draft.blocks[2], draft.blocks[1]];
  T.updateScript(id, { blocks });
  assert.deepEqual(T.getScript(id), { id, ...draft, title: 'Título editado', blocks });
});

test('S6: el esquema reconoce los campos de guion y trata contenido como un objeto opaco', async t => {
  const { validatePatch, warnUnknownKeys } = await import('../src/config-schema.mjs');
  const draft = recordedScript();
  assert.deepEqual(validatePatch({ teleprompter: { scripts: [draft] } }), []);
  const warn = t.mock.method(console, 'warn', () => {});
  warnUnknownKeys({ formato: FORMATO }, 'teleprompter.scripts.0');
  warnUnknownKeys(draft.blocks[0], 'teleprompter.scripts.0.blocks.0');
  warnUnknownKeys(draft.blocks[1], 'teleprompter.scripts.0.blocks.1');
  warnUnknownKeys(draft.blocks[1].paneles[0], 'teleprompter.scripts.0.blocks.1.paneles.0');
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), []);
});

test('S6: el tope de 1 MB incluye el contenido opaco en UTF-8 y no altera el guion existente', () => {
  const { T } = setup({ scripts: [], activeId: null });
  const draft = recordedScript();
  T.createScript(draft);
  const id = T.snapshot().activeId;
  const before = T.getScript(id);
  const contenido = { data: '界'.repeat(334_000) };
  draft.blocks[1].paneles[0].contenido = contenido;
  assert.ok(JSON.stringify(draft).length < 1_000_000);
  assert.throws(() => T.updateScript(id, draft), {
    status: 400, message: 'Los guiones ocupan demasiado: el tope total es 1000000 bytes',
  });
  assert.deepEqual(T.getScript(id), before);
  assert.deepEqual(T.snapshot().scripts, [{ id, title: draft.title }]);
});

test('tope de bloques por guion: hasta TELEPROMPTER_MAX_BLOCKS se guardan todos; por encima, 400 sin recortar ni guardar', async () => {
  const { TELEPROMPTER_MAX_BLOCKS } = await import('../src/teleprompter.mjs');
  assert.equal(TELEPROMPTER_MAX_BLOCKS, 500);
  const saves = [];
  const store = { config: { teleprompter: structuredClone(DEFAULT_TELEPROMPTER) }, save(what) { saves.push(what); } };
  const T = new Teleprompter({ store });
  const bloques = n => Array.from({ length: n }, (_, i) => ({ title: `B${i + 1}`, text: `texto ${i + 1}` }));

  // 106 bloques (el caso real) y justo en el tope: no se pierde ninguno, incluido el último.
  const { script } = T.createScript({ title: 'Largo', blocks: bloques(106) });
  assert.equal(script.blocks.length, 106);
  assert.equal(script.blocks.at(-1).text, 'texto 106');
  T.updateScript(script.id, { blocks: bloques(TELEPROMPTER_MAX_BLOCKS) });
  assert.equal(T.getScript(script.id).blocks.length, TELEPROMPTER_MAX_BLOCKS);

  // Por encima del tope: error claro, nada cambia y no se guarda.
  const antes = structuredClone(store.config.teleprompter.scripts);
  const nSaves = saves.length;
  const tope = err => err.status === 400 && /501 bloques/.test(err.message) && /500/.test(err.message);
  assert.throws(() => T.createScript({ title: 'Demasiado', blocks: bloques(TELEPROMPTER_MAX_BLOCKS + 1) }), tope);
  assert.throws(() => T.updateScript(script.id, { blocks: bloques(TELEPROMPTER_MAX_BLOCKS + 1) }), tope);
  assert.deepEqual(store.config.teleprompter.scripts, antes, 'los guiones vivos no cambian');
  assert.equal(saves.length, nSaves, 'no se guarda nada');
});

test('lookSec: a moment before the word, in tenths and within its limits; old settings get the default', () => {
  const { T, store } = setup();
  assert.equal(T.snapshot().settings.lookSec, 1.5);
  delete store.config.teleprompter.lookSec;
  assert.equal(T.snapshot().settings.lookSec, 1.5);
  assert.deepEqual([0.26, '2', 9, -1].map(v => T.settings({ lookSec: v }).settings.lookSec), [0.3, 2, 5, 0]);
  assert.throws(() => T.settings({ wpm: 200, lookSec: 'pronto' }), /lookSec tiene que ser un número/);
  assert.equal(T.snapshot().settings.wpm, 140, 'a rejected change leaves the rest as it was');
});
