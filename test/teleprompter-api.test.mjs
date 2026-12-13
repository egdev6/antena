// API del teleprompter con la app de verdad (sin red de plataformas) y clases de cliente SSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as requestHttp } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { FORMATO, recordedScript } from './helpers/recorded-script.mjs';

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
    assert.equal((await call('GET', '/api/teleprompter')).script.deck, draft.deck);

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
    ['tipo inválido', d => { d.blocks[0].tipo = 'presentación'; }, 'blocks.0.tipo: se esperaba presentacion o explicacion'],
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
  for (const [label, change, error] of cases) await t.test(label, async () => {
    const before = await readState();
    const draft = recordedScript();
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
