import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request as requestHttp } from 'node:http';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { settleApp } from './helpers/temp-dir.mjs';
import { FORMATO, recordedScript, chapterScript } from './helpers/recorded-script.mjs';
import { call, mcp, toolResult, toolError } from './helpers/public-stream-mcp.mjs';

const TIMELINE = '/api/timeline/v1';
const CURSOR = '/api/cursor-logs';
const VALIDATE = '/api/interviews/validate';
const LAN_KEY = 'test-key-not-a-credential';
const START = '2025-03-01T10:00:00.000Z';
const SESSION = { id: 'test-stream', title: 'Test stream', startedAt: START, endedAt: null };
const MARKERS = Array.from({ length: 302 }, (_, i) => ({
  id: `marker-${i}`, kind: 'marker', at: new Date(Date.parse(START) + i * 1000).toISOString(), offset: i,
  label: `Clip ${i}`, text: '', user: '', platform: 'manual', done: i === 0,
}));
const EVENT = { id: 'event-1', type: 'raid', at: START, user: 'Test viewer', text: 'Raid', sub: '', vars: { amount: 5 } };
const TIMELINE_EVENT = { id: EVENT.id, kind: 'event', type: EVENT.type, at: START, offset: 0, user: EVENT.user,
  text: EVENT.text, sub: '', amount: 5, done: false };
const LOG_ID = 'cursor-2025-03-01_10-00-00.jsonl';
const OTHER_LOG = 'cursor-2025-03-02_11-00-00.jsonl';
const MISSING_LOG = 'cursor-2000-01-01_00-00-00.jsonl';
const PIXELS = { x: -1920, y: 0, width: 1920, height: 1080 };
const HEADER = { type: 'header', version: 1, start_utc: START, host: 'fixture',
  monitors: [{ ...PIXELS, device: 'display-1', primary: true }], virtual_screen: PIXELS };
const HEADER_LINE = JSON.stringify(HEADER) + '\r\n';
const record = (type, ms, extra) => ({ type, elapsed_ms: ms, utc_ms: Date.parse(START) + ms, ...extra });
const CURSOR_TEXT = HEADER_LINE + [record('pos', 0, { x: -20, y: 42 }), record('clic', 10, { x: -20, y: 42, button: 'left', state: 'down' }),
  record('marca', 50), record('latido', 1000), record('fin', 2000)].map(row => JSON.stringify(row) + '\r\n').join('');
const PACK = { version: 1, id: 'test-interview', title: 'Test interview', guest: { name: 'Guest', bio: 'A biography' },
  rounds: [{ id: 'opening', title: 'Opening', items: [{ id: 'q1', question: 'How did it start?', aprobado: true },
    { id: 'q2', question: 'What happened next?', media: { type: 'image', file: 'example.png' },
      source: { url: 'https://example.test/source', date: '2025-01-15' }, notes: 'Presenter note', aprobado: false }] }] };
const INVALID_PACK = { ...PACK, version: 2 };
const VALID_PACK_RESULT = { ok: true, errores: [] };
const INVALID_PACK_RESULT = { ok: false, errores: ['Paquete de entrevista no válido: version: tiene que ser 1 (versión del formato)'] };
const ERROR_ID = { error: 'Id de registro de cursor no válido' };
const ERROR_MISSING_LOG = { error: 'No existe ese registro de cursor' };
const ERROR_NO_SESSION = { error: 'No existe ese directo' };
const ERROR_BAD_SESSION = { error: 'Id de directo no válido.' };

async function fixture(t, { lan = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'antena-public-stream-data-'));
  const data = path.join(root, 'data'), cursor = path.join(root, 'cursor');
  let app;
  t.after(async () => {
    // #237: stop the app and let its pending writes (session, store, interactive) land before the
    // directory goes; a late write during rm made it fail with ENOTEMPTY in CI.
    try { if (app) { app.teleprompter.stop(); app.meld.stop(); await app.closeHttp(); await settleApp(app); } }
    finally { await rm(root, { force: true, recursive: true }); }
  });
  await mkdir(data);
  await writeFile(path.join(data, 'session-current.json'), JSON.stringify({
    id: SESSION.id, title: SESSION.title, startedAt: START,
    events: [EVENT], notes: [...MARKERS].reverse().map(({ offset, ...note }) => note),
  }));
  if (lan) await writeFile(path.join(data, 'config.json'), JSON.stringify({ access: { lan: true, key: LAN_KEY } }));
  app = await createApp({ dataDir: data, mediaDir: path.join(root, 'media'), appDist: root, push: {}, log: () => {},
    cursorLogDirectory: () => cursor });
  if (lan) app.server.on('connection', socket => Object.defineProperty(socket, 'remoteAddress', { value: '192.0.2.77' }));
  const listening = once(app.server, 'listening');
  app.server.listen(0, '127.0.0.1');
  await listening;
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = (pathname, { method = 'GET', body, headers = {} } = {}) => fetch(base + pathname, {
    method, signal: AbortSignal.timeout(5000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { 'Content-Type': 'application/json', ...headers },
  });
  const json = async (pathname, status = 200, options) => {
    const response = await request(pathname, options);
    const data = await response.json();
    assert.equal(response.status, status, `${pathname}: ${JSON.stringify(data).slice(0, 300)}`);
    return data;
  };
  return { root, cursor, base, request, json };
}

const post = body => ({ method: 'POST', body });
test('timeline export returns the full current and archived session in chronological order', async t => {
  const { base, json } = await fixture(t);
  const expected = { session: SESSION, items: [TIMELINE_EVENT, ...MARKERS] };
  assert.deepEqual(await json(TIMELINE), expected);
  assert.deepEqual(await json(TIMELINE + '?kinds=marker,raid'), expected);
  assert.deepEqual(await json(TIMELINE + '?kinds=marker'), { ...expected, items: MARKERS });
  const before = await json('/api/sessions');
  assert.deepEqual(await json(TIMELINE + '?id=missing-stream', 404), ERROR_NO_SESSION);
  for (const query of ['id=%2Fignored', 'id=', 'id=test-stream&id=other']) {
    assert.deepEqual(await json(TIMELINE + '?' + query, 400), ERROR_BAD_SESSION);
  }
  assert.deepEqual(await json('/api/sessions'), before);

  const ended = await json('/api/session/end', 200, post({ id: SESSION.id }));
  const archived = { ...expected, session: { ...SESSION, endedAt: ended.session.endedAt } };
  const { session: next } = await json('/api/session/new', 200, post({ title: 'Next stream' }));
  assert.deepEqual(await json(TIMELINE + '?id=' + SESSION.id), archived);
  assert.deepEqual(await json(TIMELINE), {
    session: { id: next.id, startedAt: next.startedAt, endedAt: null, title: next.title }, items: [],
  });
  const [result, missing] = await mcp(base, [call('cronologia_directo', { id: SESSION.id, tipos: 'marker' }),
    call('cronologia_directo', { id: 'missing-stream' })]);
  assert.ok(!result.isError);
  assert.deepEqual(JSON.parse(result.content[0].text), { ...archived, items: MARKERS });
  assert.deepEqual(missing, toolError(ERROR_NO_SESSION.error));
});

test('legacy marker timeline is still capped and exposes the same HTTP and MCP response', async t => {
  const { json, base } = await fixture(t);
  const expected = { items: MARKERS.slice(-300), pending: 1, startedAt: START, title: SESSION.title, limit: 300, capped: true };
  assert.deepEqual(await json('/api/timeline?kinds=marker'), expected);
  const [result] = await mcp(base, [call('cronologia', { tipos: 'marker' })]);
  assert.ok(!result.isError);
  assert.deepEqual(JSON.parse(result.content[0].text), expected);
});

test('cursor lists and downloads read-only JSONL snapshots, preserving headers, clocks and incomplete tails', async t => {
  const { json, request, base, cursor } = await fixture(t);
  assert.deepEqual(await json(CURSOR), { logs: [] });
  assert.deepEqual(await json(`${CURSOR}/${MISSING_LOG}`, 404), ERROR_MISSING_LOG);
  await mkdir(cursor);
  await writeFile(path.join(cursor, OTHER_LOG), HEADER_LINE + '{');
  await writeFile(path.join(cursor, LOG_ID), CURSOR_TEXT);
  await writeFile(path.join(cursor, 'unrelated.jsonl'), HEADER_LINE);
  await mkdir(path.join(cursor, 'cursor-2025-03-03_10-00-00.jsonl'));
  const expectedList = { logs: [{ id: LOG_ID }, { id: OTHER_LOG }] };
  assert.deepEqual(await json(CURSOR), expectedList);
  for (const [id, value] of [[LOG_ID, CURSOR_TEXT], [OTHER_LOG, HEADER_LINE + '{']]) {
    const response = await request(`${CURSOR}/${id}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-length'), String(Buffer.byteLength(value)));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(value));
  }
  for (const id of ['unrelated.jsonl', '%zz', '%2F' + LOG_ID]) {
    assert.deepEqual(await json(`${CURSOR}/${id}`, 400), ERROR_ID);
  }
  assert.deepEqual(await json(`${CURSOR}/${MISSING_LOG}`, 404), ERROR_MISSING_LOG);
  // One line alone is valid JSON, but the MCP result must still be the original JSONL text.
  await writeFile(path.join(cursor, OTHER_LOG), HEADER_LINE);
  assert.deepEqual(await mcp(base, [call('listar_registros_cursor'), call('leer_registro_cursor', { id: OTHER_LOG }),
    call('leer_registro_cursor', { id: MISSING_LOG })]),
  [toolResult(expectedList), toolResult(HEADER_LINE), toolError(ERROR_MISSING_LOG.error)]);
  assert.deepEqual(await json(CURSOR), expectedList);
});

test('cursor download does not follow links or serve non-cursor content', async t => {
  const { json, root, cursor } = await fixture(t);
  await mkdir(cursor);
  const malformed = 'cursor-2025-03-03_10-00-00.jsonl';
  await writeFile(path.join(cursor, malformed), '{"not":"a cursor log"}\n');
  const expected = { logs: [{ id: malformed }] };
  assert.deepEqual(await json(`${CURSOR}/${malformed}`, 422), { error: 'El archivo no contiene una cabecera de cursor v1 válida' });
  const outside = path.join(root, 'outside.jsonl');
  await writeFile(outside, CURSOR_TEXT);
  await link(outside, path.join(cursor, OTHER_LOG));
  assert.deepEqual(await json(`${CURSOR}/${OTHER_LOG}`, 404), ERROR_MISSING_LOG);
  assert.deepEqual(await json(CURSOR), expected);
  await t.test('symlink', async t => {
    try { await symlink(outside, path.join(cursor, LOG_ID), 'file'); }
    catch (error) {
      if (['EPERM', 'ENOTSUP'].includes(error.code)) return t.skip(`Symlinks unavailable: ${error.code}`);
      throw error;
    }
    assert.deepEqual(await json(`${CURSOR}/${LOG_ID}`, 404), ERROR_MISSING_LOG);
    assert.deepEqual(await json(CURSOR), expected);
  });
});

test('interview validation uses the stored package format without importing or activating it', async t => {
  const { json, base } = await fixture(t);
  const ivPath = '/api/interviews/' + PACK.id;
  assert.deepEqual((await json('/api/interviews/import', 200, post(PACK))).interview, PACK);
  const before = await json('/api/interviews');
  assert.deepEqual(await json(VALIDATE, 200, post(PACK)), VALID_PACK_RESULT);
  assert.deepEqual(await json(VALIDATE, 200, post(INVALID_PACK)), INVALID_PACK_RESULT);
  assert.deepEqual(await json(ivPath), { interview: PACK });
  assert.deepEqual(await mcp(base, [call('ver_entrevista', { id: PACK.id }),
    call('validar_paquete_entrevista', { paquete: PACK }), call('validar_paquete_entrevista', { paquete: INVALID_PACK })]),
  [toolResult({ interview: PACK }), toolResult(VALID_PACK_RESULT), toolResult(INVALID_PACK_RESULT)]);
  assert.deepEqual(await json('/api/interviews'), before);
});

test('MCP can read a saved teleprompter script by id without making it active', async t => {
  const { json, base } = await fixture(t);
  const blocks = [{ title: 'S2 · Example', text: '[Presenter note]\nStart here.' }];
  const { scripts, activeId: before } = await json('/api/teleprompter/scripts', 200, post({ title: 'Draft', blocks, select: false }));
  const { id } = scripts.find(item => item.title === 'Draft');
  assert.notEqual(before, id);
  const expected = await json(`/api/teleprompter/scripts/${id}`);
  assert.deepEqual(expected.script.blocks.map(({ title, text }) => ({ title, text })), blocks);
  assert.deepEqual(await mcp(base, [call('ver_guion', { id }), call('ver_guion', { id: 'absent' })]),
  [toolResult(expected), toolError('No existe el guion «absent»')]);
  assert.equal((await json('/api/teleprompter')).activeId, before);
});

test('S3/S4: MCP crea, edita y lee los guiones de vídeo con los campos intactos, y conserva la llamada antigua', async t => {
  const { json, base } = await fixture(t);
  const draft = recordedScript();
  const [created] = await mcp(base, [call('crear_guion', { titulo: draft.title, bloques: draft.blocks, formato: FORMATO, deck: draft.deck })]);
  const { activeId: id } = JSON.parse(created.content[0].text);
  const url = '/api/teleprompter/scripts/' + id;
  const expected = { id, ...draft };
  assert.deepEqual(await json(url), { script: expected });
  const bloques = draft.blocks.map((block, i) => i === 1 ? { ...block, transicion: 'fuerte' } : block);
  const [edited] = await mcp(base, [call('editar_guion', { id, titulo: 'Sin pérdida', bloques })]);
  assert.ok(!edited.isError);
  const updated = { ...expected, title: 'Sin pérdida', blocks: bloques };
  assert.deepEqual(await json(url), { script: updated });
  assert.deepEqual(await mcp(base, [call('ver_guion', { id })]), [toolResult({ script: updated })]);

  // El JSON real de Criterio entra en crear_guion sin conversión de nombres o metadatos.
  const ejemplo = JSON.parse(await readFile(new URL('./fixtures/teleprompter/video-grabado-ejemplo.json', import.meta.url), 'utf8'));
  const [other] = await mcp(base, [call('crear_guion', ejemplo)]);
  assert.ok(!other.isError);
  const convertedId = JSON.parse(other.content[0].text).activeId;
  const fromCriterio = { script: { id: convertedId, title: ejemplo.titulo, formato: ejemplo.formato, deck: ejemplo.deck,
    blocks: ejemplo.bloques.map(({ id, title, text, ...meta }) => ({ id, title, text, ...meta })) } };
  assert.deepEqual(await json('/api/teleprompter/scripts/' + convertedId), fromCriterio);
  assert.deepEqual(await mcp(base, [call('ver_guion', { id: convertedId })]), [toolResult(fromCriterio)]);
  const [converted] = await mcp(base, [call('editar_guion', { id: 'ejemplo', ...ejemplo })]);
  assert.ok(!converted.isError);
  assert.deepEqual(await json('/api/teleprompter/scripts/ejemplo'), { script: { ...fromCriterio.script, id: 'ejemplo' } });

  const legacy = { title: 'Otro directo', blocks: [{ id: 'A', title: 'Saludo', text: 'hola' }] };
  const [old] = await mcp(base, [call('crear_guion', { titulo: legacy.title, bloques: legacy.blocks })]);
  const oldId = JSON.parse(old.content[0].text).activeId;
  const [renamed] = await mcp(base, [call('editar_guion', { id: oldId, titulo: 'Renombrado' })]);
  assert.ok(!renamed.isError);
  assert.deepEqual(await mcp(base, [call('ver_guion', { id: oldId })]),
    [toolResult({ script: { id: oldId, ...legacy, title: 'Renombrado' } })]);
});

test('S6/L14–L15: MCP crea, edita y devuelve demo y capítulos sin transformar los campos', async t => {
  const { base } = await fixture(t);
  const draft = chapterScript();
  const [created] = await mcp(base, [call('crear_guion', { titulo: draft.title, bloques: draft.blocks, formato: FORMATO })]);
  assert.ok(!created.isError, created.content[0].text);
  const { activeId: id } = JSON.parse(created.content[0].text);
  const check = () => mcp(base, [call('ver_guion', { id })]);
  assert.deepEqual(await check(), [toolResult({ script: { id, ...draft } })]);
  draft.blocks[2].inicio_s = 1.25;
  const [edited] = await mcp(base, [call('editar_guion', { id, bloques: draft.blocks })]);
  assert.ok(!edited.isError, edited.content[0].text);
  assert.deepEqual(await check(), [toolResult({ script: { id, ...draft } })]);
});

test('S1: editar_guion permite editar solo el título, solo los bloques o los dos', async () => {
  const { capabilities } = JSON.parse(await readFile(new URL('../capabilities.json', import.meta.url), 'utf8'));
  const edit = capabilities.find(cap => cap.id === 'mcp_tool.editar_guion');
  assert.match(edit.purpose, /el título y\/o los bloques/);
});

test('public reads and validation stay behind HTTP admission', async t => {
  const { cursor, json, request } = await fixture(t, { lan: true });
  await mkdir(cursor);
  await writeFile(path.join(cursor, LOG_ID), CURSOR_TEXT);
  const denied = { error: 'Acceso desde la red: abre el enlace con la clave que aparece en el panel (General › Acceso desde el móvil).' };
  const takes = '/api/teleprompter/takes';
  for (const [pathname, options] of [[TIMELINE], [CURSOR], [`${CURSOR}/${LOG_ID}`], [VALIDATE, post(PACK)], [takes]]) {
    assert.deepEqual(await json(pathname, 401, options), denied);
    const allowed = await request(pathname, { ...options, headers: { 'x-egdev-key': LAN_KEY } });
    assert.equal(allowed.status, 200, pathname);
    await allowed.arrayBuffer();
  }
  const headers = { 'x-egdev-key': LAN_KEY };
  const full = takes + '/00000000-0000-4000-8000-000000000001';
  assert.deepEqual(await json(takes, 200, { headers }), { takes: [] });
  assert.deepEqual(await json(full, 401), denied);
  assert.deepEqual(await json(full, 404, { headers }), { error: 'No existe esa toma de teleprompter' });

  const video = '/api/program/video-recording', action = post({ action: 'start' });
  assert.deepEqual(await json(video, 401, action), denied);
  assert.deepEqual(await json(video, 403, { ...action, headers: { ...headers, origin: 'https://other.invalid' } }),
    { error: 'Origen no permitido para acciones que cambian el directo.' });
  assert.deepEqual(await json(video, 409, { ...action, headers }),
    { error: 'El programa de emisión no está conectado. Conéctalo en Conexiones.' });
  assert.deepEqual(await json(takes, 200, { headers }), { takes: [] });
});

test('new MCP tools advertise read-only access', async t => {
  const { base } = await fixture(t);
  const [list] = await mcp(base, [{ method: 'tools/list' }]);
  const names = new Map(list.tools.map(tool => [tool.name, tool]));
  for (const name of ['cronologia_directo', 'listar_registros_cursor', 'leer_registro_cursor', 'validar_paquete_entrevista', 'ver_guion',
    'listar_tomas_teleprompter', 'ver_toma_teleprompter']) {
    assert.equal(names.get(name)?.annotations?.readOnlyHint, true, name);
  }
});

test('S1: cursor listing returns sorted, bounded pages through HTTP and MCP', async t => {
  const { base, cursor, json } = await fixture(t);
  const logs = Array.from({ length: 257 }, (_, i) => ({
    id: 'cursor-' + new Date(Date.parse(START) + i * 1000).toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-') + '.jsonl',
  }));
  await mkdir(cursor);
  for (const { id } of [...logs].reverse()) await writeFile(path.join(cursor, id), HEADER_LINE);
  const first = await json(CURSOR);
  assert.equal(first.logs.length, 256);
  assert.deepEqual(first, { logs: logs.slice(0, 256), next: logs[255].id });
  const last = { logs: logs.slice(256) };
  assert.deepEqual(await json(CURSOR + '?after=' + first.next), last);
  assert.deepEqual(await mcp(base, [call('listar_registros_cursor', { despues: first.next })]), [toolResult(last)]);
  for (const query of ['after=', 'after=%2Ffile', 'after=' + first.next + '&after=' + LOG_ID]) {
    assert.deepEqual(await json(CURSOR + '?' + query, 400), { error: 'Cursor de listado de registros no válido' });
  }
  assert.deepEqual(await json(CURSOR), first);
});

test('S1: the cursor MCP bound is inclusive and oversized downloads remain available over HTTP', async t => {
  const { base, cursor, request } = await fixture(t);
  const limit = 256 * 1024;
  const text = HEADER_LINE + ' '.repeat(limit - Buffer.byteLength(HEADER_LINE));
  await mkdir(cursor);
  const filename = path.join(cursor, LOG_ID);
  await writeFile(filename, text);
  const getLog = call('leer_registro_cursor', { id: LOG_ID });
  assert.deepEqual(await mcp(base, [getLog]), [toolResult(text)]);
  const oversized = text + ' ';
  await writeFile(filename, oversized);
  const [reply] = await mcp(base, [getLog]);
  assert.equal(reply.isError, true);
  assert.deepEqual(reply, toolError(`El registro de cursor supera el límite MCP de ${limit} bytes. Descárgalo por HTTP con GET ${CURSOR}/${LOG_ID}.`));
  const response = await request(`${CURSOR}/${LOG_ID}`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), oversized);
});

test('S1/S3: draft validation accepts split UTF-8 at the byte limit without changing legacy imports', async t => {
  const { base, json } = await fixture(t);
  const items = Array.from({ length: 42 }, (_, i) => ({ id: `u-${i}`, question: 'Question', aprobado: false, notes: '界'.repeat(1950) }));
  const pad = { id: 'pad', question: 'Question', aprobado: false, notes: 'x' };
  const draft = { ...PACK, rounds: [{ id: 'unicode', title: 'Unicode', items: [...items, pad] }] };
  pad.notes += 'x'.repeat(250000 - Buffer.byteLength(JSON.stringify(draft)));
  const raw = Buffer.from(JSON.stringify(draft));
  const split = raw.indexOf(Buffer.from('界')) + 1;
  assert.equal(raw.length, 250000);
  const before = await json('/api/interviews');
  const atLimit = await new Promise((resolve, reject) => {
    const req = requestHttp(base + VALIDATE, { method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' } }, res => {
      let body = '';
      res.setEncoding('utf8').on('data', chunk => { body += chunk; });
      res.on('end', () => resolve([res.statusCode, body]));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.write(raw.subarray(0, split));
    req.end(raw.subarray(split));
  });
  assert.deepEqual(atLimit, [200, JSON.stringify(VALID_PACK_RESULT)]);

  pad.notes += 'x';
  const tooLarge = { ok: false, errores: ['Paquete de entrevista no válido: paquete: ocupa demasiado: como mucho 250000 bytes'] };
  assert.deepEqual(await mcp(base, [call('validar_paquete_entrevista', { paquete: draft })]), [toolResult(tooLarge)]);
  assert.deepEqual(await json('/api/interviews'), before);

  // Transmit the larger package as ASCII JSON to isolate legacy size accounting from HTTP decoding.
  const imported = await fetch(base + '/api/interviews/import', { method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft).replaceAll('界', '\\u754c') });
  assert.equal(imported.status, 200);
  assert.deepEqual((await imported.json()).interview, draft);
  assert.deepEqual(await json('/api/interviews/' + draft.id), { interview: draft });
});

test('S1: explicit timeline filters are not silently discarded', async t => {
  const { request } = await fixture(t);
  const response = await request(TIMELINE + '?kinds=marker&kinds=raid');
  const body = await response.json();
  if (response.status === 400) {
    assert.equal(typeof body.error, 'string');
  } else {
    assert.equal(response.status, 200);
    assert.deepEqual(body.items, [TIMELINE_EVENT, ...MARKERS]);
  }
});

test('S1: cursor MCP honors the published byte bound', async t => {
  const { base, cursor } = await fixture(t);
  const { capabilities } = JSON.parse(await readFile(
    new URL('../capabilities.json', import.meta.url), 'utf8',
  ));
  const limit = capabilities.find(c => c.id === 'mcp_tool.leer_registro_cursor')
    ?.limits?.maxBytes;
  assert.ok(Number.isSafeInteger(limit) && limit >= Buffer.byteLength(HEADER_LINE));

  const text = HEADER_LINE + Array.from({ length: 33000 }, (_, i) =>
    JSON.stringify(record('pos', i * 32, { x: -(i % 1600), y: i % 900 })) + '\r\n',
  ).join('');
  await mkdir(cursor);
  await writeFile(path.join(cursor, LOG_ID), text);
  const [reply] = await mcp(base, [call('leer_registro_cursor', { id: LOG_ID })]);
  if (Buffer.byteLength(text) > limit) assert.equal(reply.isError, true);
  else assert.deepEqual(reply, toolResult(text));
});

test('S1: interview validation counts UTF-8 bytes', async t => {
  const { json } = await fixture(t);
  const body = { ...PACK, rounds: [{ id: 'unicode', title: 'Unicode',
    items: Array.from({ length: 44 }, (_, i) => ({
      id: `u-${i}`, question: 'Question', aprobado: false, notes: '界'.repeat(1950),
    })),
  }] };
  const raw = JSON.stringify(body);
  assert.ok(raw.length < 250000 && Buffer.byteLength(raw) > 250000);
  assert.deepEqual(await json(VALIDATE, 200, post(body)), {
    ok: false,
    errores: ['Paquete de entrevista no válido: paquete: ocupa demasiado: como mucho 250000 bytes'],
  });
});

test('S3: the unfiltered legacy timeline retains its original shape', async t => {
  const { json } = await fixture(t);
  assert.deepEqual(await json('/api/timeline'), {
    items: MARKERS.slice(-300), pending: 1, startedAt: START, title: SESSION.title,
  });
});

test('S1: cursor MCP enforces its byte limit on chunked downloads', async t => {
  const max = 256 * 1024;
  const header = JSON.stringify({ ...HEADER, host: 'Fixture-ñ' }) + '\r\n';
  const exact = Buffer.from(header + ' '.repeat(max - Buffer.byteLength(header)));
  const split = exact.indexOf(Buffer.from('ñ')) + 1;
  let bytes = exact;
  const server = createServer((req, res) => {
    if (req.url === '/api/status') return res.end('{}');
    if (req.url !== `${CURSOR}/${LOG_ID}`) return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson',
      'Transfer-Encoding': 'chunked',
    });
    res.write(bytes.subarray(0, split));
    res.end(bytes.subarray(split));
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await ready;
  const base = `http://127.0.0.1:${server.address().port}`;
  const read = call('leer_registro_cursor', { id: LOG_ID });

  assert.deepEqual(await mcp(base, [read]), [toolResult(exact.toString())]);
  bytes = Buffer.concat([exact, Buffer.from(' ')]);
  assert.deepEqual(await mcp(base, [read]), [toolError(
    `El registro de cursor supera el límite MCP de ${max} bytes. Descárgalo por HTTP con GET ${CURSOR}/${LOG_ID}.`,
  )]);
});
