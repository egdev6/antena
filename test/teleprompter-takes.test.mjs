import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { call, mcp, toolResult, toolError } from './helpers/public-stream-mcp.mjs';
import { FORMATO, recordedScript, chapterScript } from './helpers/recorded-script.mjs';

const START = 1_750_000_000_000;
const TAKES = '/api/teleprompter/takes';
const VIDEO = '/api/program/video-recording';
const START_RECORD = 'meld.startRecordingAction', STOP_RECORD = 'meld.stopRecordingAction';
const EMPTY = { takes: [] };
const BAD_ID = { error: 'Id de toma de teleprompter no válido' };
const NO_TAKE = { error: 'No existe esa toma de teleprompter' };
const MISSING = '00000000-0000-4000-8000-000000000001';
const AVAILABLE = { state: 'conectado', streamingKnown: true, streaming: false, recordingKnown: true, recording: false };
const started = { requested: 'start', recording: false };
const stopped = { requested: 'stop', recording: true };

function fakeClock() {
  let time = START;
  const pending = new Set();
  return {
    now: () => time,
    setTimeout(fn, delay) { const timer = { at: time + delay, fn, unref() {} }; pending.add(timer); return timer; },
    clearTimeout(timer) { pending.delete(timer); },
    skip(delta) { time += delta; },   // the clock moves but no timer has run yet
    advance(delta, { late = false } = {}) {
      const target = time + delta;
      if (late) time = target;
      for (;;) {
        const due = [...pending].filter(x => x.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        pending.delete(due);
        time = Math.max(time, due.at);
        due.fn();
      }
      time = target;
    },
  };
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'antena-takes-'));
  const clock = fakeClock(), commands = [];
  let app, base;
  const close = async () => {
    if (!app) return;
    app.teleprompter.stop();
    await app.drainAutoSession();
    await app.session.flush();
    await app.closeHttp();
    await app.store.chain;
    app = undefined;
  };
  t.after(async () => { try { await close(); } finally { await rm(root, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 }); } });
  const open = async () => {
    app = await createApp({ dataDir: root, mediaDir: path.join(root, 'media'), appDist: root, push: {}, log: () => {},
      teleprompterClock: clock, recordingTimers: clock });
    app.program.command = async command => { commands.push(command); app.program.emit('controlCommand', command); };
    const ready = once(app.server, 'listening');
    app.server.listen(0, '127.0.0.1');
    await ready;
    base = `http://127.0.0.1:${app.server.address().port}`;
  };
  await open();
  const request = async (method, url, body, status = 200) => {
    const r = await fetch(base + url, { method, signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    assert.equal(r.status, status, `${method} ${url}: ${text.slice(0, 250)}`);
    return JSON.parse(text);
  };
  return { get base() { return base; }, get app() { return app; }, root, open, close, clock, commands, request,
    status: patch => app.program.setStatus(patch), get: (url, status) => request('GET', url, undefined, status),
    video: (action, status) => request('POST', VIDEO, { action }, status),
    control: (action, arg) => request('POST', '/api/teleprompter/control', { action, arg }) };
}

function marksFor(scriptId, scriptTitle) {
  return (block, index, repeat, elapsed_ms, start = START) => ({
    scriptId, scriptTitle, blockId: block.id, index, title: block.title, repeat, utc_ms: start + elapsed_ms, elapsed_ms,
  });
}

test('S2/S5/S7/S8/S9: una toma confirmada devuelve entradas y repeticiones por HTTP y MCP, también al reabrir la app', async t => {
  const f = await fixture(t);
  const draft = recordedScript();
  const [a, b, c] = draft.blocks;
  const legacy = { title: 'Otro guion', blocks: [{ ...a, title: 'Otro bloque' }] };
  const first = await f.request('POST', '/api/teleprompter/scripts', legacy);
  const { activeId: scriptId } = await f.request('POST', '/api/teleprompter/scripts', draft);
  const mark = marksFor(scriptId, draft.title);
  const legacyMark = marksFor(first.activeId, legacy.title);
  await f.request('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 2 });
  const timeline = await f.get('/api/timeline/v1');
  f.status(AVAILABLE);
  assert.deepEqual(await f.video('start'), started);
  assert.deepEqual(await f.get(TAKES), EMPTY, 'la petición no abre una toma');
  f.status({ recording: true });
  f.status({ recording: true }); // not a second edge
  const { takes: [header] } = await f.get(TAKES);
  const id = header.id;
  assert.deepEqual(header, { id, scriptId, scriptTitle: draft.title, formato: FORMATO, deck: draft.deck, startedAt: START, endedAt: null });
  const detail = () => f.get(`${TAKES}/${id}`);
  assert.deepEqual(await detail(), { take: { ...header, marks: [mark(a, 0, false, 0)] } });
  for (const [action, arg] of [['next'], ['prev'], ['seek', 8], ['block', 'c'], ['reset']]) {
    f.clock.advance(100);
    await f.control(action, arg);
  }
  f.clock.advance(100);
  await f.request('POST', '/api/teleprompter/select', { id: first.activeId });
  f.clock.advance(100);
  await f.request('POST', '/api/teleprompter/select', { id: scriptId });
  await f.control('play');
  f.clock.advance(5999);
  assert.equal((await detail()).take.marks.length, 8, 'el avance respeta la cuenta atrás y el límite de bloque');
  f.clock.advance(1);
  assert.deepEqual((await detail()).take.marks.at(-1), mark(b, 1, true, 6700));
  f.clock.advance(4300, { late: true }); // note the crossing time, not the callback time
  assert.deepEqual((await detail()).take.marks.at(-1), mark(c, 2, true, 10700));
  f.status({ recordingKnown: false });
  await f.control('block', 'b');
  f.clock.advance(300);
  f.status({ recordingKnown: true });
  assert.equal((await detail()).take.marks.length, 10, 'no se reconstruye el intervalo desconocido');
  await f.control('reset');
  assert.deepEqual(await f.video('stop'), stopped);
  assert.equal((await detail()).take.endedAt, null, 'el RPC tampoco confirma la parada');
  f.clock.advance(250);
  f.status({ recording: false });
  await f.control('next');
  const expected = { take: { ...header, endedAt: START + 11550, marks: [
    mark(a, 0, false, 0), mark(b, 1, false, 100), mark(a, 0, true, 200), mark(c, 2, false, 300),
    mark(c, 2, true, 400), mark(a, 0, true, 500), legacyMark(legacy.blocks[0], 0, false, 600), mark(a, 0, true, 700),
    mark(b, 1, true, 6700), mark(c, 2, true, 10700), mark(a, 0, true, 11300),
  ] } };
  assert.deepEqual(await detail(), expected);
  assert.deepEqual(f.commands, [START_RECORD, STOP_RECORD]);
  assert.deepEqual(await f.get('/api/timeline/v1'), timeline);

  await f.close(); await f.open();
  assert.deepEqual(await detail(), expected);
  assert.deepEqual(await f.get('/api/teleprompter/scripts/' + scriptId), { script: { id: scriptId, ...draft } });
  const list = { takes: [{ ...header, endedAt: START + 11550 }] };
  assert.deepEqual(await f.get(TAKES), list);
  assert.deepEqual(await mcp(f.base, [call('listar_tomas_teleprompter'), call('ver_toma_teleprompter', { id }),
    call('ver_toma_teleprompter', { id: MISSING })]), [toolResult(list), toolResult(expected), toolError(NO_TAKE.error)]);
  for (const malformed of ['%zz', '%2F' + id, 'invalid']) assert.deepEqual(await f.get(`${TAKES}/${malformed}`, 400), BAD_ID);
  assert.deepEqual(await f.get(`${TAKES}/${MISSING}`, 404), NO_TAKE);
  assert.deepEqual(await f.get(TAKES), list);
});

test('S6/L14: la toma marca las entradas y repeticiones de un demo por id de bloque', async t => {
  const f = await fixture(t);
  const draft = chapterScript();
  const { activeId: scriptId } = await f.request('POST', '/api/teleprompter/scripts', draft);
  const [hook, , demo] = draft.blocks;
  f.status(AVAILABLE);
  assert.deepEqual(await f.video('start'), started);
  f.status({ recording: true });
  const { takes: [header] } = await f.get(TAKES);
  f.clock.advance(25);
  await f.control('block', demo.id);
  f.clock.advance(25);
  await f.control('block', demo.id);
  const mark = marksFor(scriptId, draft.title);
  assert.deepEqual(await f.get(`${TAKES}/${header.id}`), {
    take: { ...header, marks: [mark(hook, 0, false, 0), mark(demo, 2, false, 25), mark(demo, 2, true, 50)] },
  });
});

test('S8: el temporizador no salta notas ni pierde cruces si despierta después de dos fronteras', async t => {
  const f = await fixture(t);
  const draft = recordedScript();
  const [a, b, c] = draft.blocks;
  a.text += ' [Pausa justo en el límite]';
  await f.request('POST', '/api/teleprompter/scripts', { ...draft, blocks: [...draft.blocks, {
    id: 'd', title: 'Adiós', text: 'una dos', tipo: 'explicacion', transicion: 'suave',
  }] });
  await f.request('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 0, pauseAtNotes: true });
  f.status(AVAILABLE);
  await f.video('start'); f.status({ recording: true });
  const { takes: [header] } = await f.get(TAKES);
  const mark = marksFor(header.scriptId, draft.title);
  const read = async () => (await f.get(`${TAKES}/${header.id}`)).take.marks;
  await f.control('play'); f.clock.advance(9000, { late: true });
  const playback = (await f.get('/api/teleprompter')).playback;
  assert.deepEqual([playback.playing, playback.position], [false, 4], 'la pausa del teleprompter no cambia');
  const first = [mark(a, 0, false, 0), mark(b, 1, false, 4000)];
  assert.deepEqual(await read(), first);
  await f.control('play'); f.clock.advance(7500, { late: true });
  assert.deepEqual(await read(), [...first, mark(c, 2, false, 13000), mark({ id: 'd', title: 'Adiós' }, 3, false, 16000)]);
});

test('S8/S9: sin intención confirmada no hay toma; los rechazos no envían comandos ni modifican la lista', async t => {
  const f = await fixture(t);
  const checkEmpty = async () => assert.deepEqual(await f.get(TAKES), EMPTY);
  assert.deepEqual(await f.video('start', 409), { error: 'El programa de emisión no está conectado. Conéctalo en Conexiones.' });
  f.status({ ...AVAILABLE, recordingKnown: false });
  assert.deepEqual(await f.video('start', 409), { error: 'El programa de emisión no informa del estado de emisión y grabación.' });
  f.status({ ...AVAILABLE, streamingKnown: false });
  assert.deepEqual(await f.video('start', 409), { error: 'El programa de emisión no informa del estado de emisión y grabación.' });
  f.status({ ...AVAILABLE, streaming: true });
  for (const action of ['start', 'stop'])
    assert.deepEqual(await f.video(action, 409), { error: 'No se puede grabar un vídeo mientras estás en directo.' });
  f.status({ recording: true }); await f.control('next'); await checkEmpty();
  f.status({ ...AVAILABLE, recording: true }); await f.control('reset'); await checkEmpty();
  assert.deepEqual(await f.video('start', 409), { error: 'El programa de emisión ya está grabando.' });
  assert.deepEqual(await f.video('stop', 409), { error: 'No hay una grabación de vídeo del dock que detener.' });
  assert.deepEqual(f.commands, []);
  f.status(AVAILABLE);
  assert.deepEqual(await f.video('toggle', 400), { error: 'Indica una acción válida: start o stop.' });
  assert.deepEqual(await f.video('start'), started);
  assert.deepEqual(await f.video('start', 409), { error: 'Ya hay una orden de grabación pendiente de confirmación.' });
  f.status({ recording: true, recordingKnown: false }); await f.control('next'); await checkEmpty();
  f.status({ recordingKnown: true }); await checkEmpty(); // A lost/unconfirmed start cannot claim a later recording.
  f.status(AVAILABLE);
  assert.deepEqual(await f.video('start'), started);
  f.clock.advance(20000);
  f.status({ recording: true }); await checkEmpty();
  f.status(AVAILABLE);
  assert.deepEqual(await f.video('start'), started);
  assert.deepEqual(await f.request('POST', '/api/program/command', { command: START_RECORD }), { ok: true });
  f.status({ recording: true }); await checkEmpty();
  f.status(AVAILABLE);
  assert.deepEqual(await f.video('start'), started);
  f.status({ recording: true, streaming: true }); await checkEmpty();
  assert.deepEqual(f.commands, Array(5).fill(START_RECORD));
});

test('S9: un flanco temprano espera el ACK antes de publicar o persistir la toma', async t => {
  for (const acknowledged of [false, true]) await t.test(acknowledged ? 'RPC aceptado' : 'RPC rechazado', async t => {
    const f = await fixture(t);
    const draft = recordedScript();
    const { activeId: scriptId } = await f.request('POST', '/api/teleprompter/scripts', draft);
    const archive = path.join(f.root, 'teleprompter-takes.json');
    const edge = Promise.withResolvers(), ack = Promise.withResolvers();
    const command = f.app.program.command;
    f.app.program.command = async cmd => {
      await command(cmd);
      f.status({ recording: true });
      edge.resolve();
      await ack.promise;
      if (!acknowledged) throw new Error('OBS rechazó la petición «StartRecord».');
    };
    const exists = () => stat(archive).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    f.status(AVAILABLE);
    const start = f.video('start', acknowledged ? 200 : 500);
    let waiting;
    try {
      await edge.promise;
      f.clock.advance(33);
      await f.control('next');
      waiting = { list: await f.get(TAKES), file: await exists() };
    } finally { ack.resolve(); await start; }
    assert.deepEqual(await start, acknowledged ? started : { error: 'OBS rechazó la petición «StartRecord».' });
    assert.deepEqual(f.commands, [START_RECORD]);
    const after = await f.get(TAKES);
    await f.close();
    const persisted = await exists();
    await f.open();
    const list = await f.get(TAKES);
    if (!acknowledged) assert.deepEqual({ waiting, after, persisted, list }, {
      waiting: { list: EMPTY, file: false }, after: EMPTY, persisted: false, list: EMPTY,
    });
    else {
      assert.deepEqual(waiting, { list: EMPTY, file: false });
      assert.deepEqual(list, after);
      assert.equal(persisted, true);
      assert.equal(list.takes.length, 1);
      const [header] = list.takes;
      assert.deepEqual(header, { id: header.id, scriptId, scriptTitle: draft.title, formato: FORMATO, deck: draft.deck, startedAt: START, endedAt: null });
      const { take } = await f.get(`${TAKES}/${header.id}`);
      assert.deepEqual(take.marks.map(m => [m.blockId, m.utc_ms, m.elapsed_ms]), [['a', START, 0], ['b', START + 33, 33]]);
    }
  });
});

test('S5/S8: seleccionar un bloque que solo tiene una nota marca su propio id e índice', async t => {
  const f = await fixture(t);
  const blocks = [
    { id: 'a', title: 'Primero', text: 'Primera frase.' },
    { id: 'nota', title: 'Acotación', text: '[Mira a cámara]' },
    { id: 'b', title: 'Segundo', text: 'Segunda frase.' },
  ];
  await f.request('POST', '/api/teleprompter/scripts', { title: 'Guion de prueba', blocks });
  f.status(AVAILABLE);
  await f.video('start'); f.status({ recording: true });
  const { takes: [{ id }] } = await f.get(TAKES);
  f.clock.advance(25);
  const { playback } = await f.control('block', 'nota');
  assert.deepEqual([playback.position, playback.block], [2, 2], 'el cursor de lectura conserva su regla');
  // Cambiar un ajuste no marca el siguiente bloque que comparte la misma palabra.
  await f.request('PUT', '/api/teleprompter/settings', { mirror: true });
  f.clock.advance(25);
  await f.control('block', 1);
  f.clock.advance(25);
  await f.control('block', 'b');
  const { take } = await f.get(`${TAKES}/${id}`);
  assert.deepEqual(take.marks.map(m => [m.blockId, m.index, m.title, m.repeat, m.utc_ms, m.elapsed_ms]), [
    ['a', 0, 'Primero', false, START, 0], ['nota', 1, 'Acotación', false, START + 25, 25],
    ['nota', 1, 'Acotación', true, START + 50, 50], ['b', 2, 'Segundo', false, START + 75, 75],
  ]);
});

test('S2/S7/S8: las marcas identifican su guion aunque dos guiones compartan el id de bloque', async t => {
  const f = await fixture(t);
  const make = async title => (await f.request('POST', '/api/teleprompter/scripts', {
    title, blocks: [{ id: 'a', title: 'Primer bloque', text: 'Una frase.' }],
  })).activeId;
  const secondId = await make('Segundo guion'), firstId = await make('Primer guion');
  const select = id => f.request('POST', '/api/teleprompter/select', { id });
  f.status(AVAILABLE);
  await f.video('start'); f.status({ recording: true });
  const { takes: [{ id }] } = await f.get(TAKES);
  f.clock.advance(100); await select(secondId);
  f.clock.advance(100); await select(firstId);
  const { take } = await f.get(`${TAKES}/${id}`);
  assert.deepEqual([take.scriptId, take.scriptTitle], [firstId, 'Primer guion']);
  assert.deepEqual(take.marks.map(m => [m.scriptId, m.scriptTitle, m.blockId, m.index, m.title, m.repeat, m.elapsed_ms]), [
    [firstId, 'Primer guion', 'a', 0, 'Primer bloque', false, 0],
    [secondId, 'Segundo guion', 'a', 0, 'Primer bloque', false, 100],
    [firstId, 'Primer guion', 'a', 0, 'Primer bloque', true, 200],
  ]);
});

test('S8: una toma confirmada sigue marcando mientras emite, sin abrir otra toma', async t => {
  const f = await fixture(t);
  await f.request('PUT', '/api/config', { program: { autoSession: false } });
  const draft = recordedScript();
  await f.request('POST', '/api/teleprompter/scripts', draft);
  await f.request('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 0 });
  f.status(AVAILABLE);
  await f.video('start'); f.status({ recording: true });
  const { takes: [header] } = await f.get(TAKES);
  f.clock.advance(100);
  f.status({ streaming: true });
  await f.control('next');
  await f.control('play');
  f.clock.advance(4100);
  f.status({ recording: false });
  assert.deepEqual(await f.get(TAKES), { takes: [{ ...header, endedAt: START + 4200 }] });
  const { take } = await f.get(`${TAKES}/${header.id}`);
  assert.deepEqual(take.marks.map(m => [m.blockId, m.utc_ms, m.elapsed_ms]), [
    ['a', START, 0], ['b', START + 100, 100], ['c', START + 4100, 4100],
  ]);
  f.status({ recording: true }); await f.control('reset');
  assert.deepEqual(await f.get(TAKES), { takes: [{ ...header, endedAt: START + 4200 }] });
  assert.deepEqual(f.commands, [START_RECORD]);
});

test('S7: retiene 32 tomas, primero las recientes, independientes y con tope de tamaño', async t => {
  const f = await fixture(t);
  const title = '界'.repeat(120);
  const { activeId } = await f.request('POST', '/api/teleprompter/scripts', { title, blocks: [{ id: 'a', title, text: 'breve' }] });
  f.status(AVAILABLE);
  const ids = [];
  for (let i = 0; i < 33; i++) {
    await f.video('start'); f.status({ recording: true });
    const { takes: [header] } = await f.get(TAKES);
    ids.push(header.id);
    assert.deepEqual(header, { id: header.id, scriptId: activeId, scriptTitle: title, formato: null, startedAt: START + i * 2, endedAt: null });
    if (i === 32) for (let j = 0; j < 340; j++) f.app.teleprompter.control('reset');
    f.clock.advance(1);
    await f.video('stop'); f.status({ recording: false }); f.clock.advance(1);
  }
  await f.close(); await f.open();
  assert.deepEqual((await f.get(TAKES)).takes.map(take => take.id), ids.slice(1).reverse());
  assert.deepEqual(await f.get(`${TAKES}/${ids[0]}`, 404), NO_TAKE);
  const { take } = await f.get(`${TAKES}/${ids[32]}`);
  assert.equal(take.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(take)) <= 128 * 1024);
  assert.equal(take.endedAt, START + 65);
  const mark = marksFor(activeId, title);
  assert.deepEqual(take.marks[0], mark({ id: 'a', title }, 0, false, 0, START + 64));
  assert.deepEqual(take.marks.at(-1), mark({ id: 'a', title }, 0, true, 0, START + 64));
  assert.ok(take.marks.length > 1 && take.marks.length < 341);
});

test('a take records each timed pause with its real start and end, block and text', async t => {
  const f = await fixture(t);
  const blocks = [
    { id: 'a', title: 'Uno', text: 'uno dos [CALLA 2,4 s: suena el timbre]' },
    { id: 'b', title: 'Dos', text: '[CALLA 1 s: mira] tres cuatro [CALLA 3 s] cinco' },
  ];
  const { activeId: scriptId } = await f.request('POST', '/api/teleprompter/scripts', { title: 'Pausas', blocks });
  await f.request('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 0 });
  f.status(AVAILABLE);
  await f.video('start'); f.status({ recording: true });
  const { takes: [header] } = await f.get(TAKES);
  const read = async () => (await f.get(`${TAKES}/${header.id}`)).take;
  assert.equal(Object.hasOwn(await read(), 'pauses'), false, 'a take without pauses keeps its format');
  const pause = (block, text, planned_ms, from, to, end) => ({ scriptId, blockId: blocks[block].id, index: block, word: text === 'mira' ? 0 : 2, text, planned_ms,
    start_utc_ms: START + from, start_elapsed_ms: from, end_utc_ms: to === null ? null : START + to, end_elapsed_ms: to, end });
  const bell = pause(0, 'suena el timbre', 2400, 2000, 4400, 'auto'), mira = pause(1, 'mira', 1000, 4400, 5400, 'auto');
  await f.control('play');
  f.clock.advance(2500);
  assert.deepEqual((await read()).pauses, [{ ...bell, end_utc_ms: null, end_elapsed_ms: null, end: null }], 'open while it lasts');
  f.clock.advance(3500, { late: true });   // wakes up late: the times are still the real ones
  assert.deepEqual((await read()).pauses, [bell, mira]);
  f.clock.advance(1900);                   // third pause, from 7400
  await f.control('toggle'); f.clock.advance(10_000); await f.control('toggle');
  f.clock.advance(100);
  await f.control('block', 'b'); f.clock.advance(200); await f.control('next');
  await f.control('block', 'b'); f.clock.advance(300); f.status({ recording: false });
  const held = pause(1, '', 3000, 7400, 17_900, 'manual'), skipped = pause(1, 'mira', 1000, 18_000, 18_200, 'skip'), cut = pause(1, 'mira', 1000, 18_200, 18_500, 'cut');
  const take = await read();
  assert.deepEqual(take.pauses, [bell, mira, held, skipped, cut]);
  assert.deepEqual(take.marks.map(m => [m.blockId, m.elapsed_ms, m.repeat]), [['a', 0, false], ['b', 4400, false], ['b', 18_000, true], ['b', 18_200, true]],
    'the next block starts when the pause that closes the previous one ends');
  const { takes: [listed] } = await f.get(TAKES);
  assert.deepEqual(listed, { ...header, endedAt: START + 18_500 }, 'the list carries neither marks nor pauses');
  await f.close(); await f.open();
  assert.deepEqual(await read(), take, 'read back from disk');
});

test('a recording that starts in the middle of a pause records it from there', async t => {
  const f = await fixture(t);
  await f.request('POST', '/api/teleprompter/scripts', { title: 'P', blocks: [{ id: 'a', title: 'A', text: '[CALLA 2 s: timbre] uno' }] });
  await f.request('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 0 });
  await f.control('play'); f.clock.advance(500);
  f.status(AVAILABLE);
  await f.video('start'); f.status({ recording: true });
  f.clock.advance(1500);
  const { takes: [{ id }] } = await f.get(TAKES);
  const [pause] = (await f.get(`${TAKES}/${id}`)).take.pauses;
  assert.deepEqual([pause.start_elapsed_ms, pause.end_elapsed_ms, pause.planned_ms, pause.end], [0, 1500, 2000, 'auto']);
});

test('a pause never starts before its recording, and one that ran out is not cut by a late stop', async t => {
  const f = await fixture(t);
  await f.request('POST', '/api/teleprompter/scripts', { title: 'P', blocks: [{ id: 'a', title: 'A', text: 'uno [CALLA 2 s] dos' }] });
  await f.request('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 0 });
  f.status(AVAILABLE);
  const pauses = async () => { const { takes: [{ id }] } = await f.get(TAKES); return (await f.get(`${TAKES}/${id}`)).take.pauses.map(p => [p.start_elapsed_ms, p.end_elapsed_ms, p.end]); };
  // the recording starts 10 ms after the word is reached, before the pending timer runs
  await f.control('play');
  await f.video('start');
  f.clock.skip(1010); f.status({ recording: true });
  f.clock.advance(90); f.status({ recording: false });
  assert.deepEqual(await pauses(), [[0, 90, 'cut']]);
  // the recording stops after the pause is over, before its timer runs
  await f.control('reset');
  await f.video('start'); f.status({ recording: true });
  await f.control('play'); f.clock.advance(1000);
  f.clock.skip(2500); f.status({ recording: false });
  assert.deepEqual(await pauses(), [[1000, 3000, 'auto']]);
  // the recording stops just after the word is reached, before the pause's own timer runs
  await f.control('reset');
  await f.video('start'); f.status({ recording: true });
  await f.control('play'); f.clock.skip(1010); f.status({ recording: false });
  assert.deepEqual(await pauses(), [[1000, 1010, 'cut']]);
  // a pause that was already over when the recording starts is not recorded
  f.clock.advance(10_000); await f.control('reset'); await f.control('play'); f.clock.advance(1000);
  await f.video('start');
  f.clock.skip(2010); f.status({ recording: true });
  f.clock.advance(100); f.status({ recording: false });
  const { takes: [{ id }] } = await f.get(TAKES);
  assert.equal((await f.get(`${TAKES}/${id}`)).take.pauses, undefined);
});

test('a take records free slots next to the pauses, marked as free and with their word', async t => {
  const f = await fixture(t);
  await f.request('POST', '/api/teleprompter/scripts', { title: 'L', blocks: [{ id: 'a', title: 'A', text: 'uno' }, { id: 'b', title: 'B', text: 'dos tres [LIBRE: cuenta la feria] cuatro [CALLA 2 s: timbre]' }] });
  await f.request('PUT', '/api/teleprompter/settings', { wpm: 60, countdownSec: 0 });
  f.status(AVAILABLE);
  await f.video('start'); f.status({ recording: true });
  await f.control('play'); f.clock.advance(10_000); await f.control('toggle'); f.clock.advance(3500);
  const { takes: [{ id }] } = await f.get(TAKES);
  const { pauses } = (await f.get(`${TAKES}/${id}`)).take;
  assert.deepEqual(pauses.map(({ scriptId, start_utc_ms, end_utc_ms, ...row }) => row), [
    { blockId: 'b', index: 1, word: 2, text: 'cuenta la feria', free: true, planned_ms: null, start_elapsed_ms: 3000, end_elapsed_ms: 10_000, end: 'manual' },
    { blockId: 'b', index: 1, word: 3, text: 'timbre', planned_ms: 2000, start_elapsed_ms: 11_000, end_elapsed_ms: 13_000, end: 'auto' },
  ]);
});
