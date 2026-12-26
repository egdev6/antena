import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { prepararTomas } from '../escenarios/escenarios.mjs';
import { createApp } from '../src/server.mjs';
import { compareMcpTools } from '../vendor/kede/lib/parity.mjs';
import * as kede from '../vendor/kede/lib/validate.mjs';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const readJson = async file => JSON.parse(await read(file));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const routePattern = /^(GET|POST|PUT|DELETE) (\/(?:[a-z0-9_.-]+|:[a-zA-Z]+)(?:\/(?:[a-z0-9_.-]+|:[a-zA-Z]+))*)$/;
const routeKinds = ['api', 'overlay', 'widget', 'panel'];
const kinds = [...routeKinds, 'integration', 'mcp_tool', 'mcp_prompt', 'nexo_action', 'scenario'];
const entries = async kind => (await readJson('capabilities.json')).capabilities.filter(cap => cap.kind === kind);
const names = caps => caps.map(cap => cap.id.slice(cap.kind.length + 1)).sort();
const manifestPath = 'escenarios/manifest.json';

test('capabilities.json: formato, versión de la release, campos e ids únicos', async () => {
  const [catalog, pkg] = await Promise.all([readJson('capabilities.json'), readJson('package.json')]);
  assert.deepEqual(kede.validateCapabilities(catalog), [], 'esquema común de Kede');
  assert.equal(catalog.format, 'antena.capabilities/v1');
  assert.equal(catalog.version, pkg.version);
  assert.match(catalog.version, versionPattern);
  assert.ok(Array.isArray(catalog.capabilities) && catalog.capabilities.length > 0);
  const ids = new Set();
  for (const cap of catalog.capabilities) {
    assert.ok(kinds.includes(cap.kind), `kind: ${cap.id}`);
    if (cap.kind !== 'scenario') {
      assert.match(cap.id, /^[a-z_]+\.[a-z][a-z0-9_]*$/);
      assert.ok(cap.id.startsWith(cap.kind + '.'), cap.id);
    }
    const identity = `${cap.kind}:${cap.id}`;
    assert.ok(!ids.has(identity), `id duplicado: ${identity}`);
    ids.add(identity);
    assert.ok(nonempty(cap.purpose), `purpose: ${cap.id}`);
    assert.match(cap.since, versionPattern, `since: ${cap.id}`);
    if (cap.status !== undefined) assert.ok(['stable', 'experimental', 'blocked'].includes(cap.status), cap.id);
    assert.ok(cap.props !== undefined || cap.limits !== undefined, `props/limits: ${cap.id}`);
    if (cap.props !== undefined) {
      assert.ok(Array.isArray(cap.props) && cap.props.every(nonempty), `props: ${cap.id}`);
      assert.equal(new Set(cap.props).size, cap.props.length, `props duplicadas: ${cap.id}`);
    }
    if (cap.limits !== undefined) assert.ok(isObject(cap.limits), `limits: ${cap.id}`);
    if (routeKinds.includes(cap.kind)) assert.ok(cap.limits?.routes?.length > 0, `routes: ${cap.id}`);
    if (cap.limits?.routes !== undefined) {
      assert.ok(Array.isArray(cap.limits.routes), `routes: ${cap.id}`);
      for (const route of cap.limits.routes) assert.match(route, routePattern, cap.id);
    }
  }

  // El esquema comprueba siempre el SHA; un archivo fuente o un clon superficial
  // (como el de CI) puede no tener el commit que se usó para preparar la release.
  const checkout = new URL('../', import.meta.url);
  if (!existsSync(new URL('.git', checkout))) return;
  const gitOptions = {
    cwd: fileURLToPath(checkout), encoding: 'utf8', timeout: 10000,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  };
  const shallow = spawnSync('git', ['rev-parse', '--is-shallow-repository'], gitOptions);
  if (shallow.error?.code === 'ENOENT') return;
  assert.ifError(shallow.error);
  assert.equal(shallow.status, 0, shallow.stderr);
  if (shallow.stdout.trim() === 'true') return;
  const source = spawnSync('git', ['cat-file', '-e', `${catalog.commit}^{commit}`], gitOptions);
  assert.ifError(source.error);
  assert.equal(source.status, 0, source.stderr);
});

test('escenarios/manifest.json: esquema de Kede y versión de la release', async () => {
  const [manifest, pkg] = await Promise.all([readJson(manifestPath), readJson('package.json')]);
  assert.deepEqual(kede.validateScenarioManifest(manifest), [], 'esquema de escenarios de Kede');
  assert.equal(manifest.app, pkg.name);
  assert.equal(manifest.version, pkg.version);
});

test('escenarios/manifest.json: las capacidades scenario coinciden con las pantallas y tomas', async () => {
  const [{ pantallas, tomas }, scenarios] = await Promise.all([readJson(manifestPath), entries('scenario')]);
  const ids = [...Object.keys(pantallas), ...Object.keys(tomas)].sort();
  assert.equal(new Set(ids).size, ids.length, 'ids distintos entre pantallas y tomas');
  assert.deepEqual(scenarios.map(({ id }) => id).sort(), ids);
  for (const { id, purpose, limits } of scenarios) {
    const take = tomas[id];
    assert.equal(purpose, (take ?? pantallas[id]).descripcion, id);
    assert.deepEqual(limits, take
      ? { mode: 'web', durationSeconds: take.duracion_s, viewport: take.viewport }
      : { mode: 'web' }, id);
  }
});

test('escenarios/manifest.json: el módulo ofrece las secciones y tomas declaradas', async () => {
  const { escenarios, arrancar, secciones, tomas } = await readJson(manifestPath);
  const manifestUrl = new URL('../' + manifestPath, import.meta.url);
  const mod = await import(new URL(escenarios, manifestUrl));
  assert.equal(typeof mod[arrancar], 'function', arrancar);
  assert.deepEqual(Object.keys(mod.secciones), secciones);
  for (const name of secciones) assert.equal(typeof mod.secciones[name], 'function', name);
  assert.deepEqual(Object.keys(mod.tomas).sort(), Object.keys(tomas).sort());
  for (const [id, { grabar, ...metadata }] of Object.entries(mod.tomas)) {
    assert.equal(typeof grabar, 'function', id);
    assert.deepEqual(metadata, tomas[id], id);
  }
});

test('escenarios/escenarios.mjs: cada pantalla usada está declarada en el manifiesto', async () => {
  const { pantallas } = await readJson(manifestPath);
  const source = ts.createSourceFile('escenarios.mjs', await read('escenarios/escenarios.mjs'), ts.ScriptTarget.Latest, true);
  const referencias = [], llamadasOverlay = [];
  function visitar(node) {
    if (ts.isPropertyAssignment(node) && node.name.text === 'pantalla') referencias.push(node.initializer);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'overlay') llamadasOverlay.push(node);
    ts.forEachChild(node, visitar);
  }
  visitar(source);
  assert.ok(referencias.length > 0, 'no se encontraron referencias a pantallas');

  const valores = referencias.flatMap(ref => {
    if (!ts.isIdentifier(ref) || ref.text !== 'screen') return [ref];
    // El helper de alertas pasa su parámetro screen a rec.foto.
    const helper = ts.findAncestor(ref, ts.isFunctionDeclaration);
    assert.equal(helper?.name?.text, 'overlay');
    const parametro = helper.parameters.findIndex(({ name }) => name.text === ref.text);
    assert.ok(parametro >= 0 && llamadasOverlay.length > 0, 'no se encontraron los ids de pantalla de overlay');
    return llamadasOverlay.map(llamada => llamada.arguments[parametro] ?? llamada);
  });
  const sinDeclarar = [];
  for (const valor of valores) {
    const linea = source.getLineAndCharacterOfPosition(valor.getStart()).line + 1;
    assert.ok(ts.isStringLiteralLike(valor), `escenarios.mjs:${linea}: se esperaba un id de pantalla literal`);
    if (!Object.hasOwn(pantallas, valor.text)) sinDeclarar.push(`escenarios.mjs:${linea}: ${valor.text}`);
  }
  assert.deepEqual(sinDeclarar, [], 'pantallas no declaradas en escenarios/manifest.json');
});

const archivosDeTomas = ['public/overlay.html', 'public/widgets/chat.html', 'public/widgets/goal.html',
  'public/widgets/question.html', 'public/widgets/tierlist.html'];
const inicioHtml = '<!doctype html>\r\n';
const restoHtml = '<link href="/fonts.css" rel="stylesheet">\n<p>Captura</p>\n';
const htmlConCdn = inicioHtml + '\t<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\r\n' +
  '  <link href="https://fonts.googleapis.com/css2?family=Barlow" rel="stylesheet">\n' + restoHtml;

async function temporalTomas(t) {
  const raiz = await mkdtemp(path.join(tmpdir(), 'antena-capture-scenarios-'));
  t.after(() => rm(raiz, { recursive: true, force: true }));
  return raiz;
}

async function crearCaptura(raiz, archivos = archivosDeTomas) {
  await mkdir(path.join(raiz, 'public/widgets'), { recursive: true });
  const rutas = archivos.map(name => path.join(raiz, name));
  await Promise.all(rutas.map(ruta => writeFile(ruta, htmlConCdn)));
  return rutas;
}

function iniciarCheckoutTomas(checkout, temporal) {
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=Antena Tests', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd: checkout, encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: temporal, GIT_CONFIG_NOSYSTEM: '1' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q', '--template=');
  return git;
}

test('prepararTomas: rechaza el checkout Git sin modificar sus archivos', async t => {
  const temporal = await temporalTomas(t);
  const checkout = path.join(temporal, 'checkout');
  const anidado = path.join(checkout, 'anidado');
  const worktree = path.join(temporal, 'worktree');
  await crearCaptura(checkout);
  await crearCaptura(anidado);
  const git = iniciarCheckoutTomas(checkout, temporal);
  // En el subdirectorio solo está rastreado el último HTML, pero no se debe modificar ninguno.
  git('add', '--', 'public', 'anidado/public/widgets/goal.html');
  git('commit', '-qm', 'Fixture de capturas');
  git('worktree', 'add', '-q', '--detach', worktree, 'HEAD');

  for (const raiz of [checkout, anidado, worktree]) {
    await t.test(path.basename(raiz), async () => {
      const rutas = archivosDeTomas.map(name => path.join(raiz, name));
      const before = await Promise.all(rutas.map(ruta => readFile(ruta)));
      await assert.rejects(prepararTomas({ raiz }), {
        message: 'prepararTomas no puede modificar un checkout Git. Usa una exportación desechable fuera del checkout.',
      });
      assert.deepEqual(await Promise.all(rutas.map(ruta => readFile(ruta))), before);
    });
  }
});

test('prepararTomas: conserva la preparación de una exportación desechable sin Git', async t => {
  const raiz = await temporalTomas(t);
  const rutas = await crearCaptura(raiz);
  await prepararTomas({ raiz });
  for (const ruta of rutas) assert.equal(await readFile(ruta, 'utf8'), inicioHtml + restoHtml, ruta);
});

test('prepararTomas: permite exportaciones sin archivos rastreados dentro de un checkout', async t => {
  const checkout = await temporalTomas(t);
  iniciarCheckoutTomas(checkout, checkout);
  await writeFile(path.join(checkout, '.gitignore'), '/.montaje/\n');

  for (const [caso, dir] of [['ignorada', '.montaje'], ['no ignorada', 'temporal']]) {
    await t.test(caso, async () => {
      const raiz = path.join(checkout, dir, 'capturas', 'antena-v0.25.0-123', 'export');
      const rutas = await crearCaptura(raiz);
      await prepararTomas({ raiz });
      for (const ruta of rutas) assert.equal(await readFile(ruta, 'utf8'), inicioHtml + restoHtml, ruta);
    });
  }
});

test('prepararTomas: no modifica nada si Git no puede comprobar el checkout', async t => {
  const raiz = await temporalTomas(t);
  const rutas = await crearCaptura(raiz);
  await mkdir(path.join(raiz, '.git'));
  await assert.rejects(prepararTomas({ raiz }), {
    message: 'prepararTomas necesita una exportación desechable de Antena preparada para capturas.',
  });
  for (const ruta of rutas) assert.deepEqual(await readFile(ruta), Buffer.from(htmlConCdn), ruta);
});

test('prepararTomas: no modifica nada si la exportación está incompleta', async t => {
  const raiz = await temporalTomas(t);
  const rutas = await crearCaptura(raiz, archivosDeTomas.slice(0, -1));
  await assert.rejects(prepararTomas({ raiz }), {
    message: 'prepararTomas necesita una exportación desechable de Antena preparada para capturas. Revisa public/widgets/tierlist.html.',
  });
  for (const ruta of rutas) assert.deepEqual(await readFile(ruta), Buffer.from(htmlConCdn), ruta);
  await assert.rejects(readFile(path.join(raiz, archivosDeTomas.at(-1))), { code: 'ENOENT' });
});

test('las herramientas y prompts del catálogo coinciden con el descubrimiento MCP', async t => {
  // Listar no llama herramientas ni arranca el servidor. El opt-out protege también el fixture.
  const input = ['tools/list', 'prompts/list'].map((method, id) => JSON.stringify({ jsonrpc: '2.0', id, method }) + '\n').join('');
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('../src/mcp.mjs', import.meta.url))], {
    input, encoding: 'utf8', timeout: 10000,
    env: { ...process.env, ANTENA_NO_EMBED: '1', ANTENA_URL: 'http://127.0.0.1:1' },
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, 2, child.stdout);
  const toolList = replies.find(reply => reply.id === 0).result;
  const { prompts } = replies.find(reply => reply.id === 1).result;
  const { capabilities } = await readJson('capabilities.json');

  await t.test('tools/list: paridad de nombres y metadatos', () => {
    assert.deepEqual(compareMcpTools({ capabilities }, toolList), {
      missingInContract: [],
      missingInMcp: [],
    }, 'tools/list');
    const tools = new Map(toolList.tools.map(tool => [tool.name, tool]));
    assert.equal(tools.size, toolList.tools.length, 'tools/list: nombres duplicados');
    for (const cap of capabilities.filter(cap => cap.kind === 'mcp_tool')) {
      const tool = tools.get(cap.id.slice('mcp_tool.'.length));
      assert.ok(tool, `${cap.id}: herramienta no anunciada por tools/list`);
      const { properties, required } = tool.inputSchema;
      assert.deepEqual([...(cap.props ?? [])].sort(), Object.keys(properties).sort(), cap.id);
      assert.deepEqual([...(cap.limits?.required ?? [])].sort(), [...required].sort(), cap.id);
      const enums = Object.fromEntries(Object.entries(properties).filter(([, prop]) => prop.enum)
        .map(([key, prop]) => [key, prop.enum]));
      assert.deepEqual(cap.limits?.enums ?? {}, enums, cap.id);
      assert.equal(cap.limits?.readOnly ?? false, tool.annotations?.readOnlyHint ?? false, cap.id);
      if (tool.annotations?.destructiveHint) {
        assert.equal(cap.limits?.confirmation, required.includes('confirmar') ? 'required' : 'conditional', cap.id);
      }
    }
  });

  await t.test('prompts/list: paridad de nombres', () => {
    const promptCaps = capabilities.filter(cap => cap.kind === 'mcp_prompt');
    assert.deepEqual(names(promptCaps), prompts.map(prompt => prompt.name).sort(), 'prompts/list');
  });

  await t.test('docs/estado.md: recuento de herramientas', async () => {
    const count = /MCP con (\d+) herramientas\b/.exec(await read('docs/estado.md'));
    assert.ok(count, 'docs/estado.md: falta el recuento de herramientas MCP');
    assert.equal(Number(count[1]), toolList.tools.length, 'docs/estado.md: recuento distinto de tools/list');
  });
});

test('S1/S9: el catálogo declara las tomas de solo lectura y la orden de grabación sin emisión', async () => {
  const { capabilities } = await readJson('capabilities.json');
  const byId = new Map(capabilities.map(capability => [capability.id, capability]));
  const routes = byId.get('api.teleprompter_takes')?.limits;
  assert.deepEqual(routes?.routes, ['GET /api/teleprompter/takes', 'GET /api/teleprompter/takes/:id']);
  assert.equal(routes.readOnly, true);
  assert.deepEqual(byId.get('api.program_video_recording')?.limits?.routes, ['POST /api/program/video-recording']);
  for (const id of ['listar_tomas_teleprompter', 'ver_toma_teleprompter'])
    assert.equal(byId.get('mcp_tool.' + id)?.limits?.readOnly, true);
  for (const id of ['crear_guion', 'editar_guion'])
    assert.deepEqual(byId.get('mcp_tool.' + id)?.limits?.enums?.formato, ['video-grabado/1']);
});

test('las rutas publicadas responden en un servidor aislado', { timeout: 20000 }, async t => {
  const { capabilities } = await readJson('capabilities.json');
  const routes = new Set(capabilities.flatMap(cap => cap.limits?.routes ?? []));
  const root = await mkdtemp(path.join(tmpdir(), 'antena-capabilities-'));
  let app;
  t.after(async () => {
    try { await app?.closeHttp(); }
    finally { await rm(root, { force: true, recursive: true }); }
  });
  // createApp monta el router; startServer activaría los productores e integraciones de directo.
  app = await createApp({ dataDir: root, mediaDir: path.join(root, 'media'), appDist: root, push: {}, log: () => {},
    cursorLogDirectory: () => path.join(root, 'cursor') });
  const listening = once(app.server, 'listening');
  app.server.listen(0, '127.0.0.1');
  await listening;
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = (method, pathname, body) => fetch(base + pathname, {
    method, body, signal: AbortSignal.timeout(5000), redirect: 'error',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
  });
  let overlayId, themeId;
  if ([...routes].some(route => /^GET \/(?:api\/custom-overlays|custom)\/:id/.test(route))) {
    const created = await request('POST', '/api/custom-overlays', JSON.stringify({ name: 'Catálogo de prueba' }));
    assert.equal(created.status, 200);
    overlayId = (await created.json()).overlay.id;
  }
  if ([...routes].some(route => route.startsWith('GET /api/themes/:id/'))) {
    const response = await request('GET', '/api/themes');
    assert.equal(response.status, 200);
    themeId = (await response.json()).themes[0].id;
  }
  const missingId = 'catalog-fixture';
  const cursorPath = '/api/cursor-logs/:id';
  const missing = {
    [cursorPath]: 'No existe ese registro de cursor',
    '/api/metrics/v1/sessions/:id': 'No existe ese directo',
    '/api/interviews/:id': `No existe la entrevista «${missingId}»`,
    '/api/teleprompter/scripts/:id': `No existe el guion «${missingId}»`,
    '/api/teleprompter/takes/:id': 'No existe esa toma de teleprompter',
    '/sd/custom/:id': `No existe el atajo «${missingId}»`,
  };
  for (const route of routes) {
    const parsed = routePattern.exec(route);
    assert.ok(parsed, route);
    const [, method, pattern] = parsed;
    const id = pattern === cursorPath ? 'cursor-2000-01-01_00-00-00.jsonl' :
      pattern === '/api/teleprompter/takes/:id' ? '00000000-0000-4000-8000-000000000001' :
      /^\/(?:api\/custom-overlays|custom)\//.test(pattern) ? overlayId :
      pattern.startsWith('/api/themes/') ? themeId : undefined;
    const pathname = pattern.replace(/:[a-zA-Z]+/g, param => param === ':type' ? 'follow' : (id ?? missingId));
    if (pathname === '/api/media/upload' && method === 'POST') {
      // El upload binario no pasa por readBody: sin nombre, no llega a crear un archivo.
      const response = await request(method, pathname);
      assert.equal(response.status, 400, route);
      assert.match((await response.json()).error, /^Formato no admitido\./, route);
    } else if (method !== 'GET') {
      // El dispatcher solo lee JSON tras encontrar la ruta; no se ejecuta el handler de escritura.
      const response = await request(method, pathname, '{');
      assert.equal(response.status, 400, route);
      assert.deepEqual(await response.json(), { error: 'JSON no válido' }, route);
    } else {
      const response = await request(method, pathname);
      if (Object.hasOwn(missing, pattern)) {
        assert.equal(response.status, 404, route);
        assert.deepEqual(await response.json(), { error: missing[pattern] }, route);
      } else {
        assert.equal(response.status, 200, route);
        if (pathname === '/api/stream') {
          assert.match(response.headers.get('content-type'), /^text\/event-stream/, route);
          await response.body.cancel();
        } else {
          await response.arrayBuffer();
        }
      }
    }
  }
});

test('las acciones Nexo del catálogo son las publicadas por el menú de Windows', async () => {
  const source = await read('src-tauri/src/nexo_policy.rs');
  // Leer los ids publicados, no los labels dinámicos, ni las otras acciones de la bandeja.
  const menu = [...source.matchAll(/^pub fn hub_menu(?:_items)?\([^\n]*\{\n([\s\S]*?)^\}/gm)].map(match => match[1]).join('\n');
  const ids = [...new Set([...menu.matchAll(/(?:^\s*\(|\bitem\()"([a-z]+)",/gm)].map(match => match[1]))].sort();
  assert.ok(ids.length > 0, 'menú de Nexo vacío');
  assert.deepEqual(names(await entries('nexo_action')), ids);
});
