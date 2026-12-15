// API del teleprompter con la app de verdad (sin red de plataformas) y clases de cliente SSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as requestHttp } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { FORMATO, recordedScript, chapterScript } from './helpers/recorded-script.mjs';

async function start() {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'egdev-tp-'));
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), push: {}, log: () => {} });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || r.status), { status: r.status }); return d;
  };
  return { app, base, call, close: async () => {
    try { app.teleprompter.stop(); app.meld.stop(); await app.closeHttp(); await app.store.chain; }
    finally { await rm(dataDir, { recursive: true, force: true }); }
  } };
}

/** Abre un SSE y devuelve los eventos que llegan en la ventana dada. */
function openSse(base, client, ms = 700) {
  return new Promise((resolve, reject) => {
    const ctrl = new AbortController();
    const events = [];
    fetch(`${base}/api/stream?client=${client}`, { signal: ctrl.signal }).then(async res => {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const t = setTimeout(() => { ctrl.abort(); resolve(events); }, ms);
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(chunk)?.[1];
            const data = /^data: (.*)$/m.exec(chunk)?.[1];
            if (ev) events.push({ event: ev, data: data || '' });
          }
        }
      } catch { /* abort al cerrar */ }
      clearTimeout(t); ctrl.abort(); resolve(events);
    }).catch(reject);
  });
}

test('teleprompter: guion, control, Stream Deck, widget y estado en /api/state', async () => {
  const { base, call, close } = await start();
  try {
    const st = await call('GET', '/api/state');
    assert.equal(st.teleprompter.activeId, 'ejemplo');
    const c = await call('POST', '/api/teleprompter/scripts', { title: 'Directo', blocks: [{ title: 'A', text: 'uno dos [nota] tres' }, { title: 'B', text: 'cuatro' }] });
    assert.equal(c.script.title, 'Directo');
    assert.equal(c.activeId, c.script.id);
    assert.equal((await call('POST', '/api/teleprompter/control', { action: 'next' })).playback.position, 3);
    assert.equal((await call('POST', '/sd/teleprompter-inicio')).position, 0);
    assert.equal((await call('POST', '/sd/teleprompter-siguiente')).position, 3);
    const s = await call('PUT', '/api/teleprompter/settings', { wpm: 150, mirror: true });
    assert.equal(s.settings.wpm, 150);
    assert.equal((await call('GET', '/api/config')).teleprompter.mirror, true);
    await assert.rejects(call('POST', '/api/teleprompter/control', { action: 'saltar' }), /Acción desconocida/);
    const html = await fetch(base + '/widget/teleprompter').then(r => r.text());
    assert.match(html, /teleprompter/);
    const sources = await call('GET', '/api/sources');
    assert.ok(sources.panels.some(p => p.id === 'teleprompter'));
    const sd = await call('GET', '/api/shortcuts');
    assert.ok(sd.actions.includes('teleprompter'));
    await call('DELETE', `/api/teleprompter/scripts/${c.script.id}`);
    assert.equal((await call('GET', '/api/teleprompter')).activeId, 'ejemplo');
  } finally { await close(); }
});

// ---------- correcciones de revisión (#143): kinds de cliente SSE y errores 400 ----------

test('un cliente widget que no es el teleprompter nunca recibe el texto del guion', async () => {
  const { base, call, close } = await start();
  try {
    const chatSse = openSse(base, 'widget', 900);
    await new Promise(r => setTimeout(r, 150));   // deja que el SSE conecte primero
    await call('POST', '/api/teleprompter/scripts', { title: 'Secreto', blocks: [{ title: 'A', text: 'marca-de-agua-unica-8f2c' }] });
    const events = await chatSse;
    const tp = events.filter(e => e.event === 'teleprompter');
    assert.deepEqual(tp, [], 'ningún evento teleprompter para un widget genérico');
    assert.ok(!events.some(e => e.data.includes('marca-de-agua-unica-8f2c')), 'el texto del guion no se filtra por otro canal');
  } finally { await close(); }
});

test('el cliente teleprompter (y el panel) sí reciben el guion', async () => {
  const { base, call, close } = await start();
  try {
    const tpSse = openSse(base, 'teleprompter', 900);
    await new Promise(r => setTimeout(r, 150));
    await call('POST', '/api/teleprompter/scripts', { title: 'Visible', blocks: [{ title: 'A', text: 'texto-para-el-prompter-3d1a' }] });
    const events = await tpSse;
    assert.ok(events.some(e => e.event === 'teleprompter' && e.data.includes('texto-para-el-prompter-3d1a')), 'llega el snapshot del teleprompter con su texto');
  } finally { await close(); }
});

function splitUtf8(base, method, url, draft, character) {
  const raw = Buffer.from(JSON.stringify(draft));
  const lead = raw.indexOf(Buffer.from(character));
  assert.ok(lead >= 0);
  return new Promise((resolve, reject) => {
    const req = requestHttp(base + url, {
      method, signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve([res.statusCode, JSON.parse(body)]));
    });
    req.on('error', reject);
    req.write(raw.subarray(0, lead + 1));
    req.end(raw.subarray(lead + 1));
  });
}

test('S3/S4: escritura y lectura HTTP conservan el formato, con un carácter UTF-8 partido entre dos trozos', async () => {
  const { base, call, close } = await start();
  try {
    const draft = recordedScript();
    const [status, response] = await splitUtf8(base, 'POST', '/api/teleprompter/scripts', draft, '漢');
    assert.equal(status, 200);
    const id = response.activeId;
    const url = '/api/teleprompter/scripts/' + id;
    const expected = { id, ...draft };
    assert.deepEqual(await call('GET', url), { script: expected });
    assert.equal(response.script.formato, FORMATO);
    assert.equal(response.script.deck, draft.deck);
    const edited = await call('PUT', url, { title: 'Editado' });
    assert.equal(edited.script.deck, draft.deck);
    assert.deepEqual(await call('GET', url), { script: { ...expected, title: 'Editado' } });
    const { script: playback } = await call('GET', '/api/teleprompter');
    assert.equal(playback.deck, draft.deck);
    for (const block of playback.blocks) assert.deepEqual(Object.keys(block), ['id', 'title', 'text', 'start', 'words', 'tokens']);

    // El guion antiguo conserva exactamente su forma, incluidos orden de claves y texto.
    const legacy = { title: 'Directo heredado', blocks: [{ id: 'Mi ID', title: 'Inicio', text: 'hola [nota]' }] };
    const made = await call('POST', '/api/teleprompter/scripts', legacy);
    const legacyId = made.activeId;
    assert.equal(await fetch(base + '/api/teleprompter/scripts/' + legacyId).then(r => r.text()),
      JSON.stringify({ script: { id: legacyId, ...legacy } }));
    assert.equal(Object.hasOwn((await call('GET', '/api/teleprompter')).script, 'formato'), false);
  } finally { await close(); }
});

test('S6: PUT conserva un acento partido entre trozos en un guion de vídeo grande', async t => {
  const { base, call, close } = await start();
  t.after(close);
  const draft = recordedScript();
  const { activeId: id } = await call('POST', '/api/teleprompter/scripts', draft);
  const url = '/api/teleprompter/scripts/' + id;
  draft.blocks[1].paneles[0].contenido.locucion = 'x'.repeat(190_000) + 'género';
  const [status, response] = await splitUtf8(base, 'PUT', url, draft, 'é');
  assert.equal(status, 200);
  assert.equal(response.activeId, id);
  assert.deepEqual(await call('GET', url), { script: { id, ...draft } });
});

test('S6: deck es opcional en un guion de vídeo sin bloques de presentación', async t => {
  const { call, close } = await start();
  t.after(close);
  const { deck, ...draft } = recordedScript();
  draft.blocks.shift();
  const { activeId: id, script } = await call('POST', '/api/teleprompter/scripts', draft);
  const url = '/api/teleprompter/scripts/' + id;
  assert.equal(Object.hasOwn(script, 'deck'), false);
  assert.deepEqual(await call('GET', url), { script: { id, ...draft } });
  assert.equal((await call('PUT', url, { deck })).script.deck, deck);
  assert.deepEqual(await call('GET', url), { script: { id, ...draft, deck } });
});

test('S6/L14: un demo inicial puede omitir inicio_s, paneles, transicion y deck', async t => {
  const { call, close } = await start();
  t.after(close);
  const draft = { title: 'Demo inicial', formato: FORMATO, blocks: [
    { id: 'demo', title: 'Captura', text: 'Vamos a verlo.', tipo: 'demo', pantalla: 'clip' },
  ] };
  const { activeId: id } = await call('POST', '/api/teleprompter/scripts', draft);
  assert.deepEqual(await call('GET', '/api/teleprompter/scripts/' + id), { script: { id, ...draft } });
});

test('S6/L14–L15: acepta dos bloques de apertura sin capítulo y conserva demo y capítulos en CRUD y snapshot', async t => {
  const { call, close } = await start();
  t.after(close);
  const draft = chapterScript();
  const { activeId: id } = await call('POST', '/api/teleprompter/scripts', draft);
  const url = '/api/teleprompter/scripts/' + id;
  const read = async () => {
    assert.deepEqual(await call('GET', url), { script: { id, ...draft } });
    const { script: { blocks } } = await call('GET', '/api/teleprompter');
    const [, , demo, closing] = draft.blocks;
    assert.deepEqual(blocks.map(({ id, title, text, start, words, tokens, ...metadata }) => metadata), [
      {}, {}, { pantalla: demo.pantalla, inicio_s: demo.inicio_s, capitulo: demo.capitulo }, { capitulo: closing.capitulo },
    ], 'el snapshot incluye los campos nuevos, no los paneles opacos');
  };
  await read();
  draft.blocks[2].inicio_s = 1.25;
  draft.blocks[2].paneles = [];
  assert.equal((await call('PUT', url, { blocks: draft.blocks })).activeId, id);
  await read();
});

test('S6/L14: admite un capítulo en presentacion y el total de 12 capítulos', async t => {
  const { call, close } = await start();
  t.after(close);
  const draft = recordedScript();
  const [presentacion, explicacion] = draft.blocks;
  draft.blocks = Array.from({ length: 12 }, (_, i) => ({
    ...(i === 0 ? presentacion : explicacion), id: 'capitulo-' + (i + 1),
    capitulo: { numero: i + 1, total: 12, titulo: `Capítulo ${i + 1}` },
  }));
  const { activeId: id } = await call('POST', '/api/teleprompter/scripts', draft);
  assert.deepEqual(await call('GET', '/api/teleprompter/scripts/' + id), { script: { id, ...draft } });
});

const prefix = 'Guion de vídeo no válido: ';
test('S6: los rechazos HTTP de creación y edición no alteran los guiones, el activo ni el avance', async t => {
  const { app, base, call, close } = await start();
  t.after(close);
  // El guion original es deliberadamente distinto de cualquiera de las solicitudes inválidas.
  const legacy = { title: 'Original', blocks: [{ id: 'original', title: 'Original', text: 'palabra' }] };
  const id = (await call('POST', '/api/teleprompter/scripts', legacy)).activeId;
  await app.store.chain;
  const url = '/api/teleprompter/scripts/' + id;
  const readState = async () => {
    const { playback: { serverNow, ...playback }, ...snapshot } = await call('GET', '/api/teleprompter');
    return [await call('GET', url), await call('GET', '/api/config?path=teleprompter.scripts'), snapshot, playback,
      (await call('GET', '/api/status')).persistence];
  };
  const badDeck = 'deck: se esperaba un deck <serie>/<slug> (minúsculas, números o guiones)';
  const cases = [
    ['formato desconocido', d => { d.formato = 'video-grabado/2'; }, 'formato: se esperaba video-grabado/1'],
    ['formato null', d => { d.formato = null; }, 'formato: se esperaba video-grabado/1'],
    ['bloques no es lista', d => { d.blocks = {}; }, 'blocks: se esperaba una lista'],
    ['sin id', d => { delete d.blocks[0].id; }, 'blocks.0.id: se esperaba un id estable (1–40 caracteres: minúsculas, números o guiones)'],
    ['id inválido', d => { d.blocks[0].id = 'A\n'; }, 'blocks.0.id: se esperaba un id estable (1–40 caracteres: minúsculas, números o guiones)'],
    ['id largo', d => { d.blocks[0].id = 'a'.repeat(41); }, 'blocks.0.id: se esperaba un id estable (1–40 caracteres: minúsculas, números o guiones)'],
    ['id repetido', d => { d.blocks[1].id = d.blocks[0].id; }, 'blocks.1.id: id de bloque repetido'],
    ['tipo inválido', d => { d.blocks[0].tipo = 'presentación'; }, 'blocks.0.tipo: se esperaba presentacion, explicacion o demo'],
    ['diapositiva ausente', d => { delete d.blocks[0].diapositiva; }, 'blocks.0.diapositiva: se requiere un id de diapositiva'],
    ['diapositiva sin id', d => { d.blocks[0].diapositiva = ' '; }, 'blocks.0.diapositiva: se requiere un id de diapositiva'],
    ['diapositiva incompatible', d => { d.blocks[1].diapositiva = 'slide'; }, 'blocks.1.diapositiva: solo en presentacion'],
    ['paneles incompatibles', d => { d.blocks[0].paneles = []; }, 'blocks.0.paneles: solo en explicacion'],
    ['paneles no es lista', d => { d.blocks[1].paneles = {}; }, 'blocks.1.paneles: se esperaba una lista'],
    ['plantilla inválida', d => { d.blocks[1].paneles[0].plantilla = 'flujo'; }, 'blocks.1.paneles.0.plantilla: se esperaba un id de plantilla de Montaje'],
    ['clave no literal', d => { d.blocks[1].paneles[0].clave = 'Palabra clave'; }, 'blocks.1.paneles.0.clave: se esperaba una palabra o frase literal del texto'],
    ['contenido no es objeto', d => { d.blocks[1].paneles[0].contenido = []; }, 'blocks.1.paneles.0.contenido: se esperaba un objeto'],
    ['transición ausente', d => { delete d.blocks[1].transicion; }, 'blocks.1.transicion: se esperaba suave, fuerte o marca'],
    ['transición inválida', d => { d.blocks[0].transicion = 'de marca'; }, 'blocks.0.transicion: se esperaba suave, fuerte o marca'],
    ...['demo/portada', 'Una-ficha.c2', 'una--ficha.c0', 'portada.c01', 'portada.c-1', 'portada.c2\n'].map(value =>
      [`diapositiva inválida: ${JSON.stringify(value)}`, d => { d.blocks[0].diapositiva = value; }, 'blocks.0.diapositiva: se esperaba un id de diapositiva <id>.c<N>']),
    ['falta deck con presentación', d => { delete d.deck; }, 'deck: se requiere un deck para bloques presentacion'],
    ...['serie', 'serie/ruta/deck', 'Serie/deck', 'serie/', 'serie/deck\n', null, 12].map(value =>
      [`deck inválido: ${JSON.stringify(value)}`, d => { d.deck = value; }, badDeck]),
    ['deck inválido sin presentación', d => { d.blocks.shift(); d.deck = 'sin-slash'; }, badDeck],
  ];
  const badClip = 'pantalla: se esperaba un id de clip en kebab-case (minúsculas, números y guiones)';
  const badStart = 'inicio_s: se esperaba un número finito mayor o igual que 0';
  const demoCases = [
    ['falta pantalla', b => { delete b.pantalla; }, badClip],
    ...['', 'Captura', '-clip', 'clip-', 'clip--01', 'clip/01', 'clip_01', 'clip\n', 1].map(value =>
      [`pantalla inválida: ${JSON.stringify(value)}`, b => { b.pantalla = value; }, badClip]),
    ...[-0.25, '1.25', null, JSON.rawJSON('1e309')].map(value =>
      [`inicio_s inválido: ${JSON.stringify(value)}`, b => { b.inicio_s = value; }, badStart]),
    ['demo con diapositiva', b => { b.diapositiva = 'portada.c0'; }, 'diapositiva: solo en presentacion'],
    ['demo sin transición obligatoria', b => { delete b.transicion; }, 'transicion: se esperaba suave, fuerte o marca'],
    ['transición incorrecta en demo', b => { b.transicion = 'de marca'; }, 'transicion: se esperaba suave, fuerte o marca'],
    ['paneles de demo no es lista', b => { b.paneles = {}; }, 'paneles: se esperaba una lista'],
    ['panel de demo no es objeto', b => { b.paneles[0] = []; }, 'paneles.0: se esperaba un objeto'],
    ['plantilla incorrecta en demo', b => { b.paneles[0].plantilla = 'flujo'; }, 'paneles.0.plantilla: se esperaba un id de plantilla de Montaje'],
    ['clave no literal en demo', b => { b.paneles[0].clave = 'Palabra clave'; }, 'paneles.0.clave: se esperaba una palabra o frase literal del texto'],
    ['contenido no es objeto en demo', b => { b.paneles[0].contenido = []; }, 'paneles.0.contenido: se esperaba un objeto'],
  ];
  for (const [label, change, error] of demoCases)
    cases.push([label, d => change(d.blocks[2]), 'blocks.2.' + error, chapterScript]);

  const chaptersOnly = () => {
    const draft = chapterScript();
    const { pantalla, inicio_s, ...explanation } = draft.blocks[2];
    draft.blocks[2] = { ...explanation, tipo: 'explicacion' };
    return draft;
  };
  const chapterCases = [
    ...[null, []].map(value => [`capitulo no es objeto: ${JSON.stringify(value)}`, b => { b.capitulo = value; }, 'capitulo: se esperaba un objeto']),
    ...[undefined, 0, 100, 1.5, '1'].map(value => [`numero inválido: ${JSON.stringify(value)}`, b => { b.capitulo.numero = value; },
      'capitulo.numero: se esperaba un entero entre 1 y 99']),
    ...[undefined, 1, 13, 2.5, '2'].map(value => [`total inválido: ${JSON.stringify(value)}`, b => { b.capitulo.total = value; },
      'capitulo.total: se esperaba un entero entre 2 y 12']),
    ['numero mayor que total', b => { b.capitulo.numero = 3; }, 'capitulo.numero: no puede superar el total de capítulos'],
    ...[undefined, 42, '', ' \t\n', 'a'.repeat(49), 'uno dos tres cuatro cinco seis siete'].map(value =>
      [`titulo inválido: ${JSON.stringify(value)}`, b => { b.capitulo.titulo = value; },
        'capitulo.titulo: se esperaba un título no vacío de hasta 48 caracteres y 6 palabras']),
  ];
  for (const [label, change, error] of chapterCases)
    cases.push([label, d => change(d.blocks[2]), 'blocks.2.' + error, chaptersOnly]);
  cases.push(
    ['el primer marcador no es 1', d => { d.blocks[2].capitulo.numero = 2; }, 'blocks.2.capitulo.numero: se esperaba el capítulo 1', chaptersOnly],
    ['hay un salto de capítulo', d => { d.blocks[2].capitulo.total = 3; d.blocks[3].capitulo.total = 3; d.blocks[3].capitulo.numero = 3; },
      'blocks.3.capitulo.numero: se esperaba el capítulo 2', chaptersOnly],
    ['hay un capítulo repetido', d => { d.blocks[3].capitulo.numero = 1; }, 'blocks.3.capitulo.numero: se esperaba el capítulo 2', chaptersOnly],
    ['cambia el total de capítulos', d => { d.blocks[3].capitulo.total = 3; }, 'blocks.3.capitulo.total: debe coincidir con el total de capítulos (2)', chaptersOnly],
    ['falta un marcador de capítulo', d => { delete d.blocks[3].capitulo; }, 'blocks: se esperaban 2 capítulos, se encontró 1', chaptersOnly],
  );
  for (const [label, change, error, makeDraft = recordedScript] of cases) await t.test(label, async () => {
    const before = await readState();
    const draft = makeDraft();
    change(draft);
    for (const [method, target] of [['POST', '/api/teleprompter/scripts'], ['PUT', url]]) {
      const rejected = await fetch(base + target, { method, body: JSON.stringify(draft), signal: AbortSignal.timeout(5000) });
      assert.deepEqual([rejected.status, await rejected.text()], [400, JSON.stringify({ error: prefix + error })]);
      assert.deepEqual(await readState(), before);
    }
  });
});

test('id de guion no decodificable (decodeURIComponent roto) responde 400', async () => {
  const { base, call, close } = await start();
  try {
    for (const method of ['PUT', 'DELETE']) {
      const r = await fetch(base + '/api/teleprompter/scripts/%zz', { method, body: method === 'PUT' ? JSON.stringify({ title: 'x' }) : undefined });
      assert.equal(r.status, 400, method);
    }
  } finally { await close(); }
});

test('the MCP server keeps the same recorded-video format id without importing the server code', async () => {
  const { readFile } = await import('node:fs/promises');
  const { VIDEO_SCRIPT_FORMAT } = await import('../src/teleprompter.mjs');
  const source = await readFile(new URL('../src/mcp.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from '\.\/teleprompter\.mjs'/);
  assert.equal(source.match(/^export const VIDEO_SCRIPT_FORMAT = '([^']+)';$/m)?.[1], VIDEO_SCRIPT_FORMAT);
});
