import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'fetch-node.mjs');
const payload = 'synthetic-node-executable';
const hash = createHash('sha256').update(payload).digest('hex');
const version = process.version;
// La versión del sidecar universal se fija en el script (Node 24 LTS); los tests la leen de ahí
// para no duplicar el dato y fallan si algún día deja de ser 24.
const UNIVERSAL_VERSION = readFileSync(SCRIPT, 'utf8').match(/UNIVERSAL_NODE_VERSION = '(v[^']+)'/)[1];

function fixture({ ci = true, sums = `${hash}  win-x64/node.exe\n`, status = 200 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'antena-node-sidecar-'));
  mkdirSync(path.join(dir, 'scripts'));
  const script = path.join(dir, 'scripts', 'fetch-node.mjs');
  writeFileSync(script, readFileSync(SCRIPT));
  const executable = path.join(dir, 'node.exe');
  writeFileSync(executable, payload);
  const dest = path.join(dir, 'src-tauri', 'binaries', 'node-x86_64-pc-windows-msvc.exe');
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, 'original');
  const sumsFile = path.join(dir, 'SHASUMS256.txt');
  writeFileSync(sumsFile, sums);
  const log = path.join(dir, 'requests');
  const preload = path.join(dir, 'preload.mjs');
  writeFileSync(preload, `
import { appendFileSync, readFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
Object.defineProperty(process, 'platform', { value: 'win32' });
Object.defineProperty(process, 'arch', { value: 'x64' });
Object.defineProperty(process, 'execPath', { value: process.env.FAKE_EXECUTABLE });
childProcess.execFileSync = () => 'host: x86_64-pc-windows-msvc\\n';
syncBuiltinESMExports();
globalThis.fetch = async url => {
  appendFileSync(process.env.REQUEST_LOG, url + '\\n');
  return new Response(readFileSync(process.env.FAKE_SUMS), { status: Number(process.env.FAKE_STATUS) });
};
`);
  const run = () => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script], {
    encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...(ci ? { CI: 'true' } : {}),
      FAKE_EXECUTABLE: executable, FAKE_SUMS: sumsFile, FAKE_STATUS: String(status), REQUEST_LOG: log },
  });
  return { dir, dest, log, run };
}

test('desktop:node en CI verifica el ejecutable exacto antes de copiarlo', () => {
  const f = fixture();
  try {
    const r = f.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, `Node ${version} copiado a ${path.join('src-tauri', 'binaries', 'node-x86_64-pc-windows-msvc.exe')} (0 MB)\n`);
    assert.equal(readFileSync(f.dest, 'utf8'), payload);
    assert.equal(readFileSync(f.log, 'utf8'), `https://nodejs.org/dist/${version}/SHASUMS256.txt\n`);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('desktop:node en CI rechaza un binario alterado sin cambiar el sidecar', () => {
  const wrong = createHash('sha256').update('different binary').digest('hex');
  const f = fixture({ sums: `${hash}  node-${version}-win-x64.zip\n${wrong}  win-x64/node.exe\n` });
  try {
    const r = f.run();
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `✗ SHA-256 de Node ${version} no coincide con SHASUMS256.txt (win-x64/node.exe).\n`);
    assert.equal(readFileSync(f.dest, 'utf8'), 'original');
    assert.equal(readFileSync(f.log, 'utf8'), `https://nodejs.org/dist/${version}/SHASUMS256.txt\n`);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('desktop:node en CI rechaza SHASUMS sin entrada única válida y un HTTP 503', () => {
  const cases = [
    { sums: `${hash}  node-${version}-win-x64.zip\n`, error: '✗ SHASUMS256.txt no contiene una única entrada válida para win-x64/node.exe.\n' },
    { sums: `${hash}  win-x64/node.exe\n${hash}  win-x64/node.exe\n`, error: '✗ SHASUMS256.txt no contiene una única entrada válida para win-x64/node.exe.\n' },
    // Regla de main: se cuenta toda línea que termine en el archivo, aunque esté mal formada.
    // Una entrada válida más un duplicado roto debe fallar, no pasar con la válida.
    { sums: `${hash}  win-x64/node.exe\nentrada-rota  win-x64/node.exe\n`, error: '✗ SHASUMS256.txt no contiene una única entrada válida para win-x64/node.exe.\n' },
    { status: 503, error: `✗ No se pudo descargar SHASUMS256.txt de Node ${version} (503).\n` },
  ];
  for (const { error, ...options } of cases) {
    const f = fixture(options);
    try {
      const r = f.run();
      assert.equal(r.status, 1);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, error);
      assert.equal(readFileSync(f.dest, 'utf8'), 'original');
      assert.equal(readFileSync(f.log, 'utf8'), `https://nodejs.org/dist/${version}/SHASUMS256.txt\n`);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test('desktop:node en CI de macOS copia el ejecutable del runner sin SHASUMS', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'antena-node-sidecar-macos-'));
  try {
    mkdirSync(path.join(dir, 'scripts'));
    writeFileSync(path.join(dir, 'scripts', 'fetch-node.mjs'), readFileSync(SCRIPT));
    const executable = path.join(dir, 'node');
    writeFileSync(executable, payload);
    const dest = path.join(dir, 'src-tauri', 'binaries', 'node-aarch64-apple-darwin');
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, 'original');
    const log = path.join(dir, 'requests');
    const preload = path.join(dir, 'preload.mjs');
    writeFileSync(preload, `
import { appendFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
Object.defineProperty(process, 'platform', { value: 'darwin' });
Object.defineProperty(process, 'arch', { value: 'arm64' });
Object.defineProperty(process, 'execPath', { value: process.env.FAKE_EXECUTABLE });
childProcess.execFileSync = () => 'host: aarch64-apple-darwin\\n';
syncBuiltinESMExports();
globalThis.fetch = async url => {
  appendFileSync(process.env.REQUEST_LOG, url + '\\n');
  return new Response('', { status: 200 });
};
`);
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(dir, 'scripts', 'fetch-node.mjs')], {
      encoding: 'utf8', timeout: 60_000,
      env: { PATH: process.env.PATH, CI: 'true', FAKE_EXECUTABLE: executable, REQUEST_LOG: log },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, `Node ${version} copiado a ${path.join('src-tauri', 'binaries', 'node-aarch64-apple-darwin')} (0 MB)\n`);
    assert.equal(readFileSync(dest, 'utf8'), payload);
    assert.throws(() => readFileSync(log), { code: 'ENOENT' }, 'no SHASUMS download on macOS CI');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('desktop:node en CI solo admite Windows x64 y macOS: el resto falla sin copiar', () => {
  const cases = [
    { platform: 'linux', arch: 'x64', host: 'x86_64-unknown-linux-gnu', dest: 'node-x86_64-unknown-linux-gnu' },
    { platform: 'win32', arch: 'arm64', host: 'aarch64-pc-windows-msvc', dest: 'node-aarch64-pc-windows-msvc.exe' },
  ];
  for (const c of cases) {
    const dir = mkdtempSync(path.join(tmpdir(), 'antena-node-sidecar-ci-guard-'));
    try {
      mkdirSync(path.join(dir, 'scripts'));
      writeFileSync(path.join(dir, 'scripts', 'fetch-node.mjs'), readFileSync(SCRIPT));
      const executable = path.join(dir, 'node-fake');
      writeFileSync(executable, payload);
      const dest = path.join(dir, 'src-tauri', 'binaries', c.dest);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, 'original');
      const log = path.join(dir, 'requests');
      const preload = path.join(dir, 'preload.mjs');
      writeFileSync(preload, `
import { appendFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
Object.defineProperty(process, 'platform', { value: '${c.platform}' });
Object.defineProperty(process, 'arch', { value: '${c.arch}' });
Object.defineProperty(process, 'execPath', { value: process.env.FAKE_EXECUTABLE });
childProcess.execFileSync = () => 'host: ${c.host}\\n';
syncBuiltinESMExports();
globalThis.fetch = async url => {
  appendFileSync(process.env.REQUEST_LOG, url + '\\n');
  return new Response('', { status: 200 });
};
`);
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(dir, 'scripts', 'fetch-node.mjs')], {
        encoding: 'utf8', timeout: 60_000,
        env: { PATH: process.env.PATH, CI: 'true', FAKE_EXECUTABLE: executable, REQUEST_LOG: log },
      });
      assert.equal(r.status, 1, `${c.platform}/${c.arch}: ${r.stdout}${r.stderr}`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, '✗ La verificación de Node en CI solo admite Windows x64 (y copia sin red en macOS).\n');
      assert.equal(readFileSync(dest, 'utf8'), 'original', 'el sidecar no cambia');
      assert.throws(() => readFileSync(log), { code: 'ENOENT' }, 'sin descargas');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('desktop:node local conserva la copia sin red', () => {
  const f = fixture({ ci: false });
  try {
    const r = f.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, `Node ${version} copiado a ${path.join('src-tauri', 'binaries', 'node-x86_64-pc-windows-msvc.exe')} (0 MB)\n`);
    assert.equal(readFileSync(f.dest, 'utf8'), payload);
    assert.throws(() => readFileSync(f.log), { code: 'ENOENT' });
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

// Fixture del sidecar universal: tarballs sintéticos en un directorio local, sin red. El preload
// fija darwin y sustituye fetch (por eso el esquema file:// de ANTENA_NODE_DIST funciona aquí:
// el fetch real de Node no lo admite); tar se ejecuta de verdad para extraer bin/node.
const ARCHS = ['arm64', 'x64'];
// tar.exe existe en Windows 10+ y en macOS/Linux; si faltara, los tests universales se saltan.
const HAS_TAR = spawnSync('tar', ['--version'], { encoding: 'utf8' }).status === 0;
function universalFixture({ platform = 'darwin', status = 200, corrupt = {}, omit = [], badTar = [], renameFailAt = 0, rmFail = false } = {}) {
  // realpath: en macOS /var es un enlace a /private/var y las aserciones comparan rutas reales.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'antena-node-universal-')));
  mkdirSync(path.join(dir, 'scripts'));
  const script = path.join(dir, 'scripts', 'fetch-node.mjs');
  writeFileSync(script, readFileSync(SCRIPT));
  const dist = path.join(dir, 'dist');
  mkdirSync(dist, { recursive: true });
  const hashes = {};
  for (const arch of ARCHS) {
    const name = `node-${UNIVERSAL_VERSION}-darwin-${arch}.tar.gz`;
    const root = `node-${UNIVERSAL_VERSION}-darwin-${arch}`;
    const tree = path.join(dir, 'trees', arch);
    // badTar: el tarball pasa la verificación de hash pero no contiene bin/node.
    const member = badTar.includes(arch) ? `${root}/README` : `${root}/bin/node`;
    mkdirSync(path.join(tree, path.dirname(member)), { recursive: true });
    writeFileSync(path.join(tree, member), `synthetic-node-${arch}`);
    execFileSync('tar', ['-czf', path.join(dist, name), '-C', tree, member]);
    hashes[arch] = createHash('sha256').update(readFileSync(path.join(dist, name))).digest('hex');
  }
  writeFileSync(path.join(dist, 'SHASUMS256.txt'), `${ARCHS
    .filter(arch => !omit.includes(arch))
    .map(arch => `${corrupt[arch] ?? hashes[arch]}  node-${UNIVERSAL_VERSION}-darwin-${arch}.tar.gz`)
    .join('\n')}\n`);
  const dest = path.join(dir, 'src-tauri', 'binaries', 'node-aarch64-apple-darwin');
  const destX64 = path.join(dir, 'src-tauri', 'binaries', 'node-x86_64-apple-darwin');
  const destStale = path.join(dir, 'src-tauri', 'binaries', 'node-universal-apple-darwin');
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, 'original');
  writeFileSync(destX64, 'original');
  // Resto de la versión anterior del script, que hacía el lipo manualmente.
  writeFileSync(destStale, 'stale-universal');
  const log = path.join(dir, 'requests');
  const preload = path.join(dir, 'preload.mjs');
  writeFileSync(preload, `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
const realExecFile = childProcess.execFile;
Object.defineProperty(process, 'platform', { value: process.env.FAKE_PLATFORM });
Object.defineProperty(process, 'arch', { value: 'arm64' });
Object.defineProperty(process, 'execPath', { value: process.env.FAKE_EXECUTABLE });
childProcess.execFileSync = () => 'host: aarch64-apple-darwin\\n';
childProcess.execFile = (file, args, options, callback) => {
  if (typeof options === 'function') { callback = options; options = {}; }
  if (file === 'lipo') {
    // Simula lipo -create <a> <b> -output <out>: concatena las entradas para que el test
    // verifique que ambas arquitecturas entraron al sidecar universal (lipo real es solo macOS).
    const outIdx = args.indexOf('-output');
    const inputs = args.slice(1, outIdx);
    writeFileSync(args[outIdx + 1], 'LIPO:' + inputs.map(p => readFileSync(p, 'utf8')).join('|'));
    callback(null);
    return;
  }
  return realExecFile(file, args, options, callback);
};
import fsPromises from 'node:fs/promises';
const realRename = fsPromises.rename;
let renameCalls = 0;
fsPromises.rename = async (from, to) => {
  renameCalls += 1;
  if (Number(process.env.FAKE_RENAME_FAIL_AT) === renameCalls) throw new Error('rename simulado fallido');
  return realRename(from, to);
};
const realRm = fsPromises.rm;
fsPromises.rm = async (p, options) => {
  if (process.env.FAKE_RM_FAIL === '1' && !String(p).includes('.node-universal-')) throw new Error('rm simulado fallido');
  return realRm(p, options);
};
syncBuiltinESMExports();
globalThis.fetch = async url => {
  appendFileSync(process.env.REQUEST_LOG, url + '\\n');
  const status = Number(process.env.FAKE_STATUS);
  if (status !== 200) return new Response('', { status });
  return new Response(readFileSync(fileURLToPath(url)), { status: 200 });
};
`);
  const run = () => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script, '--universal'], {
    encoding: 'utf8', timeout: 120_000,
    env: { PATH: process.env.PATH, FAKE_PLATFORM: platform, ANTENA_NODE_DIST: pathToFileURL(dist).href,
      FAKE_EXECUTABLE: path.join(dir, 'missing-local-node'), FAKE_STATUS: String(status),
      FAKE_RENAME_FAIL_AT: String(renameFailAt), FAKE_RM_FAIL: rmFail ? '1' : '',
      REQUEST_LOG: log },
  });
  return { dir, dest, destX64, destStale, destUniversal: destStale, dist, log, run, distUrl: pathToFileURL(dist).href };
}

test('package.json expone desktop:node:universal con --universal', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['desktop:node:universal'], 'node scripts/fetch-node.mjs --universal');
  assert.equal(pkg.scripts['desktop:build:mac'], 'tauri build --target universal-apple-darwin --bundles app,dmg');
});

test('el sidecar universal queda fijado a Node 24 y la release de Windows no cambia', () => {
  // El mínimo de macOS 13.5 se eligió para Node 24: el sidecar no puede ser el Node del runner.
  assert.match(UNIVERSAL_VERSION, /^v24\./);
  // bundle.targets nsis-only y desktop:node en el job de Windows protegen la release existente.
  const conf = JSON.parse(readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  assert.deepEqual(conf.bundle.targets, ['nsis']);
  const release = readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(release, /run: pnpm desktop:node\n/);
});

test('desktop:node:universal extrae los binarios oficiales por arquitectura para Tauri', { skip: HAS_TAR ? false : 'tar no disponible' }, () => {
  const f = universalFixture();
  try {
    const r = f.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, `Node ${UNIVERSAL_VERSION} universal: sidecars oficiales arm64 + x64 y universal (lipo) en src-tauri/binaries (0 + 0 MB en tarballs)\n`);
    // Cada arquitectura queda en el nombre que cada pasada de compilación de Tauri espera.
    assert.equal(readFileSync(f.dest, 'utf8'), 'synthetic-node-arm64');
    assert.equal(readFileSync(f.destX64, 'utf8'), 'synthetic-node-x64');
    // El preload simula darwin, pero el FS es el real: en Windows chmod no da modos POSIX.
    if (process.platform !== 'win32') {
      assert.equal(statSync(f.dest).mode & 0o777, 0o755);
      assert.equal(statSync(f.destX64).mode & 0o777, 0o755);
      assert.equal(statSync(f.destUniversal).mode & 0o777, 0o755);
    }
    assert.equal(readFileSync(f.log, 'utf8'), [
      `${f.distUrl}/SHASUMS256.txt`,
      `${f.distUrl}/node-${UNIVERSAL_VERSION}-darwin-arm64.tar.gz`,
      `${f.distUrl}/node-${UNIVERSAL_VERSION}-darwin-x64.tar.gz`,
    ].join('\n') + '\n');
    // El bundler universal exige node-universal-apple-darwin ya universal: el script lo crea
    // con lipo de ambos binarios (aquí simulado) y lo instala, sobrescribiendo el resto viejo.
    assert.equal(readFileSync(f.destUniversal, 'utf8'), 'LIPO:synthetic-node-arm64|synthetic-node-x64');
    // Nunca toca el Node local.
    assert.equal(existsSync(path.join(f.dir, 'missing-local-node')), false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('desktop:node:universal rechaza un sha256 que no coincide sin tocar el sidecar', { skip: HAS_TAR ? false : 'tar no disponible' }, () => {
  const f = universalFixture({ corrupt: { arm64: 'f'.repeat(64) } });
  try {
    const r = f.run();
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `✗ SHA-256 de node-${UNIVERSAL_VERSION}-darwin-arm64.tar.gz no coincide con SHASUMS256.txt.\n`);
    assert.equal(readFileSync(f.dest, 'utf8'), 'original');
    assert.equal(readFileSync(f.destX64, 'utf8'), 'original');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('desktop:node:universal falla en la segunda arquitectura sin tocar ningún sidecar', { skip: HAS_TAR ? false : 'tar no disponible' }, () => {
  const f = universalFixture({ badTar: ['x64'] });
  try {
    const r = f.run();
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `✗ No se pudo extraer bin/node de node-${UNIVERSAL_VERSION}-darwin-x64.tar.gz.\n`);
    // Ningún sidecar cambia aunque arm64 ya se hubiera extraído bien.
    assert.equal(readFileSync(f.dest, 'utf8'), 'original');
    assert.equal(readFileSync(f.destX64, 'utf8'), 'original');
    assert.equal(readFileSync(f.destStale, 'utf8'), 'stale-universal');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('desktop:node:universal falla fuera de macOS sin descargar nada', { skip: HAS_TAR ? false : 'tar no disponible' }, () => {
  const f = universalFixture({ platform: 'win32' });
  try {
    const r = f.run();
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '✗ El binario universal de Node solo se puede crear en macOS (darwin).\n');
    assert.equal(readFileSync(f.dest, 'utf8'), 'original');
    assert.equal(existsSync(f.log), false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('desktop:node:universal falla cerrado sin entrada válida o con HTTP 503', { skip: HAS_TAR ? false : 'tar no disponible' }, () => {
  const cases = [
    { options: { omit: ['arm64'] }, error: `✗ SHASUMS256.txt no contiene una única entrada válida para node-${UNIVERSAL_VERSION}-darwin-arm64.tar.gz.\n` },
    { options: { status: 503 }, error: `✗ No se pudo descargar SHASUMS256.txt de Node ${UNIVERSAL_VERSION} (503).\n` },
  ];
  for (const { options, error } of cases) {
    const f = universalFixture(options);
    try {
      const r = f.run();
      assert.equal(r.status, 1);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, error);
      assert.equal(readFileSync(f.dest, 'utf8'), 'original');
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test('desktop:node:universal avisa que debe re-ejecutarse cuando falla un rename y retira los destinos', { skip: HAS_TAR ? false : 'tar no disponible' }, () => {
  const f = universalFixture({ renameFailAt: 2 });
  try {
    const r = f.run();
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '✗ rename simulado fallido (se retiraron los destinos, incluido un par anterior que funcionaba; vuelve a ejecutar pnpm desktop:node:universal)\n');
    // Los tres destinos se retiran, también el par universal anterior que funcionaba.
    assert.equal(existsSync(f.dest), false);
    assert.equal(existsSync(f.destX64), false);
    assert.equal(existsSync(f.destUniversal), false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('desktop:node:universal relanza el error original si la limpieza falla', { skip: HAS_TAR ? false : 'tar no disponible' }, () => {
  const f = universalFixture({ renameFailAt: 2, rmFail: true });
  try {
    const r = f.run();
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '✗ rename simulado fallido\n');
    // La limpieza fallida no retira nada: el primer rename ya instalado queda, el resto intacto.
    assert.equal(readFileSync(f.dest, 'utf8'), 'synthetic-node-arm64');
    assert.equal(readFileSync(f.destX64, 'utf8'), 'original');
    assert.equal(readFileSync(f.destStale, 'utf8'), 'stale-universal');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});
