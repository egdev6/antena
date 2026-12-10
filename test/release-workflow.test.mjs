// Release manual (#162): comprobación de versión antes de compilar y forma del workflow.
// El workflow no se puede ejecutar aquí; se prueba el script que usa y su estructura.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'release-check.mjs');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'release.yml');

function repo({ pkg = '0.9.0', tauri = '0.9.0', cargo = '0.9.0' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'egdev-release-check-'));
  mkdirSync(path.join(dir, 'src-tauri'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'antena', version: pkg }));
  writeFileSync(path.join(dir, 'src-tauri', 'tauri.conf.json'), JSON.stringify({ productName: 'antena', version: tauri }));
  writeFileSync(path.join(dir, 'src-tauri', 'Cargo.toml'),
    `[package]\nname = "antena"\nversion = "${cargo}"\n\n[dependencies]\nserde = { version = "1" }\n`);
  return dir;
}
// #87: a synchronous child cannot be interrupted by --test-timeout; bound it here.
const check = (args, cwd = ROOT) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', timeout: 60_000 });

test('release-check acepta la versión cuando coincide en los tres manifiestos', () => {
  const dir = repo();
  try {
    const r = check(['0.9.0', '--root', dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'v0.9.0');
    assert.equal(r.stderr, '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('release-check rechaza una versión distinta y nombra el manifiesto', () => {
  const dir = repo({ cargo: '0.8.0' });
  const otraDir = repo();
  try {
    const r = check(['0.9.0', '--root', dir]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /src-tauri\/Cargo\.toml tiene 0\.8\.0, no 0\.9\.0/);
    const otra = check(['1.0.0', '--root', otraDir]);
    assert.equal(otra.status, 1);
    assert.match(otra.stderr, /package\.json tiene 0\.9\.0, no 1\.0\.0/);
    writeFileSync(path.join(dir, 'src-tauri', 'tauri.conf.json'), '{ roto');
    const rota = check(['0.9.0', '--root', dir]);
    assert.equal(rota.status, 1);
    assert.match(rota.stderr, /src-tauri\/tauri\.conf\.json: no se pudo leer/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(otraDir, { recursive: true, force: true });
  }
});

test('release-check rechaza versiones mal formadas o ausentes', () => {
  for (const v of ['', 'v0.9.0', '0.9', '0.9.0; rm -rf /', '$(id)']) {
    const r = check(v ? [v] : []);
    assert.equal(r.status, 1, `«${v}»`);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /versión no válida|falta la versión/, `«${v}»`);
  }
});

test('la versión del repositorio coincide en los tres manifiestos y tiene sus notas', () => {
  const version = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const r = check([version]);
  assert.equal(r.status, 0, r.stderr);
  const notas = readFileSync(path.join(ROOT, 'docs', 'releases', `v${version}.md`), 'utf8');
  assert.match(notas, /no está firmado/, 'las notas avisan del instalador sin firma');
  assert.match(notas, /### Agradecimientos/);
});

// #245: un job por plataforma y un único latest.json con windows-x86_64, darwin-aarch64 y darwin-x86_64.
const jobDe = (yml, nombre) => yml.match(new RegExp(`^  ${nombre}:\\n([\\s\\S]*?)(?=^  \\S|(?![\\s\\S]))`, 'm'))?.[1] || '';
const pasosDe = cuerpo => cuerpo.split(/^ {6}- name: /m).slice(1);
const paso = (pasos, nombre) => pasos.findIndex(p => p.startsWith(nombre));

test('el workflow de release es manual, solo desde main y crea un borrador: instalador sin firma de código de Windows, actualización firmada', () => {
  const yml = readFileSync(WORKFLOW, 'utf8');
  const on = yml.match(/^on:\n([\s\S]*?)^\S/m)?.[1] || '';
  assert.match(on, /^\s+workflow_dispatch:/m, 'se lanza a mano');
  assert.doesNotMatch(on, /^\s+(push|pull_request|release|schedule|workflow_run):/m, 'sin disparadores automáticos');
  assert.match(yml, /^permissions:\s*\n\s+contents: read/m, 'permisos por defecto de solo lectura');
  assert.match(yml, /runs-on: windows-2022/);
  assert.match(yml, /runs-on: macos-15/, 'hay un job propio de macOS');
  // #245: cada job de plataforma corta fuera de main antes de tocar nada
  for (const job of ['build-windows', 'build-macos']) {
    const pasos = pasosDe(jobDe(yml, job));
    assert.ok(pasos.length > 0, `existe el job ${job}`);
    assert.match(pasos[0], /^Solo desde main\n\s+if: github\.ref != 'refs\/heads\/main'[\s\S]*exit 1/, `la guarda de main es el primer paso de ${job} y corta`);
    for (const p of pasos) {
      const run = p.match(/^ {8}run: ?\|?\n?([\s\S]*?)(?=^ {8}\S|(?![\s\S]))/m)?.[1] || '';
      assert.doesNotMatch(run, /\$\{\{/, `«${p.split('\n')[0]}» (${job}): nada de \${{ }} dentro de run`);
    }
    const version = pasos.find(p => p.startsWith('Comprobar la versión')) || '';
    assert.match(version, /node scripts\/release-check\.mjs "\$VERSION"/, `${job}: comprueba la versión por variable de entorno`);
    assert.match(version, /test -f "docs\/releases\/v\$VERSION\.md"/, `${job}: las notas se comprueban antes de compilar`);
  }
  assert.match(yml, /^ {4}permissions:\s*\n\s+contents: write/m, 'escritura solo en el job');
  assert.match(yml, /bundle\/nsis\/antena_"\$VERSION"_x64-setup\.exe/, 'nombre exacto del instalador');
  assert.match(yml, /timeout-minutes: 90/);
  assert.match(yml, /timeout-minutes: 120/, 'macOS compila dos arquitecturas');
  assert.match(yml, /pnpm install --frozen-lockfile/);
  assert.match(yml, /pnpm fonts/, 'el instalador lleva las fuentes de la marca (public/fonts no está en git)');
  assert.match(yml, /pnpm desktop:node\n/);
  assert.match(yml, /pnpm desktop:node:universal/, 'el sidecar de Node universal para macOS');
  assert.match(yml, /pnpm app:build/);
  assert.match(yml, /pnpm exec tauri build/);
  assert.match(yml, /pnpm desktop:build:mac/, 'compilación universal de macOS (app + dmg)');
  const firma = pasosDe(jobDe(yml, 'sign-and-release'));
  const borrador = firma.find(p => p.startsWith('Borrador de release')) || '';
  assert.match(borrador, /gh release create "v\$VERSION" "\$EXE" "\$EXE\.sig" "\$DMG" "\$TGZ" "\$TGZ\.sig" latest\.json [^\n]*--draft/, 'el borrador lleva los archivos de Windows y de macOS');
  // El updater nativo (ODD antena-ux-ajustes L3) firma la actualización con minisign; el instalador
  // sigue sin firma de código de Windows (Authenticode) y la app de macOS sin firma de Apple (#244).
  assert.doesNotMatch(yml, /certificate|signtool|authenticode/i, 'sin firma de código de Windows');
  assert.doesNotMatch(yml, /secrets\.APPLE_|APPLE_CERTIFICATE|APPLE_ID|APPLE_PASSWORD|APPLE_TEAM_ID/, 'la notarización de Apple (#244) queda fuera de este cambio');
  const secretos = new Set([...yml.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m => m[1]));
  for (const s of secretos) assert.ok(['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'GITHUB_TOKEN'].includes(s), `secreto no previsto: ${s}`);
  for (const linea of yml.split('\n').filter(l => /\$\{\{\s*secrets\./.test(l))) {
    assert.match(linea, /^ {10}TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)?: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)? \}\}$/, `los secretos solo van en env: ${linea.trim()}`);
  }
  for (const job of ['build-windows', 'build-macos', 'sign-and-release']) {
    for (const p of pasosDe(jobDe(yml, job)).filter(p => /secrets\./.test(p))) assert.match(p, /^ {8}env:\n/m, `«${p.split('\n')[0]}» (${job}): los secretos entran por env`);
  }
  for (const uses of yml.match(/uses: \S+/g) || []) assert.match(uses, /@[0-9a-f]{40}$/, `${uses} fijada por SHA`);
});

// Updater signing guards (ODD antena-ux-ajustes L3): without them a release could ship with the
// placeholder public key, without signing, or with a latest.json the app cannot verify.
test('release: las guardas de clave pública y secreto cortan antes de compilar y firmar, respectivamente', () => {
  const yml = readFileSync(WORKFLOW, 'utf8');
  for (const { job, compilar } of [
    { job: 'build-windows', compilar: 'Compilar el instalador' },
    { job: 'build-macos', compilar: 'Compilar la app y el dmg de macOS' },
  ]) {
    const pasos = pasosDe(jobDe(yml, job));
    const i = paso(pasos, compilar);
    assert.ok(i > 0, `existe el paso de compilación de ${job}`);
    const pubkey = paso(pasos, 'Clave pública del updater configurada');
    assert.ok(pubkey >= 0 && pubkey < i, `la guarda de la clave pública va antes de compilar en ${job}`);
    assert.match(pasos[pubkey], /grep -q 'PLACEHOLDER_UPDATER_PUBKEY' src-tauri\/tauri\.conf\.json[\s\S]*exit 1/, 'el marcador de la clave pública corta la release');
  }
  const pasos = pasosDe(jobDe(yml, 'sign-and-release'));
  const secreto = paso(pasos, 'Secreto de firma del updater');
  const firmarWin = paso(pasos, 'Firmar el instalador');
  const firmarMac = paso(pasos, 'Firmar el actualizador de macOS');
  assert.ok(secreto > 0 && secreto < firmarWin && firmarWin < firmarMac, 'la guarda del secreto va antes de firmar ambas plataformas');
  assert.match(pasos[secreto], /^ {10}TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}$/m, 'la guarda recibe el secreto por env');
  assert.match(pasos[secreto], /if \[ -z "\$\{TAURI_SIGNING_PRIVATE_KEY:-\}" \]; then[\s\S]*exit 1/, 'sin la clave de firma la release se corta');
});

test('release: las firmas del updater existen y no están vacías', () => {
  const pasos = pasosDe(jobDe(readFileSync(WORKFLOW, 'utf8'), 'sign-and-release'));
  const comprobarWin = pasos[paso(pasos, 'Comprobar firma del updater')] || '';
  assert.match(comprobarWin, /test -s "\$EXE\.sig" \|\| \{[^}]*exit 1; \}/, 'sin .sig (o vacío) la release se corta');
  const comprobarMac = pasos[paso(pasos, 'Comprobar la firma del actualizador de macOS')] || '';
  assert.match(comprobarMac, /test -s "\$TGZ\.sig" \|\| \{[^}]*exit 1; \}/, 'sin .sig de macOS (o vacío) la release se corta');
});

test('release: latest.json lleva las tres plataformas con URL y firma (Windows igual que antes)', () => {
  const pasos = pasosDe(jobDe(readFileSync(WORKFLOW, 'utf8'), 'sign-and-release'));
  const i = paso(pasos, 'Manifiesto del updater (latest.json)');
  assert.ok(i > paso(pasos, 'Comprobar la firma del actualizador de macOS') && i < paso(pasos, 'Borrador de release'), 'el manifiesto se genera tras comprobar los .sig y antes del borrador');
  const script = pasos[i].match(/node --input-type=module - <<'NODE'\n([\s\S]*?)\n {10}NODE\n/)?.[1];
  assert.ok(script, 'el paso genera latest.json con un script de Node');
  // se ejecuta el script del workflow tal cual sobre unos .sig y unas notas falsos
  const dir = mkdtempSync(path.join(tmpdir(), 'egdev-latest-json-'));
  try {
    mkdirSync(path.join(dir, 'docs', 'releases'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'releases', 'v1.2.3.md'), '# notas\r\nhola\r\n');
    const exe = path.join(dir, 'antena_1.2.3_x64-setup.exe');
    writeFileSync(exe + '.sig', 'firma-de-prueba\n');
    const tgz = path.join(dir, 'antena.app.tar.gz');
    writeFileSync(tgz + '.sig', 'firma-mac-de-prueba\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-'], {
      cwd: dir, input: script.replace(/^ {10}/gm, ''), encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, VERSION: '1.2.3', EXE: exe, TGZ: tgz, MAC_OK: 'success', GITHUB_REPOSITORY: 'egdev6/antena' },
    });
    assert.equal(r.status, 0, r.stderr);
    const manifest = JSON.parse(readFileSync(path.join(dir, 'latest.json'), 'utf8'));
    assert.equal(manifest.version, '1.2.3');
    assert.equal(manifest.notes, '# notas\nhola\n');
    // Esquema del actualizador de Tauri (tauri-plugin-updater 2.14.1, RemoteRelease): version,
    // notes, pub_date y platforms: { «{os}-{arch}»: { signature, url } }; en macOS la clave es
    // darwin-{arch} (la app prueba «darwin-{arch}-{installer}» y cae en «darwin-{arch}»).
    assert.deepEqual(Object.keys(manifest.platforms), ['windows-x86_64', 'darwin-aarch64', 'darwin-x86_64'], 'las tres plataformas, ni más ni menos');
    // criterio 3 (#245): la entrada de Windows no cambia (misma firma y misma URL que antes)
    assert.deepEqual(manifest.platforms['windows-x86_64'], {
      signature: 'firma-de-prueba',
      url: 'https://github.com/egdev6/antena/releases/download/v1.2.3/antena_1.2.3_x64-setup.exe',
    });
    // el .app.tar.gz universal (misma firma y URL) sirve a las dos arquitecturas de macOS
    const darwin = { signature: 'firma-mac-de-prueba', url: 'https://github.com/egdev6/antena/releases/download/v1.2.3/antena.app.tar.gz' };
    assert.deepEqual(manifest.platforms['darwin-aarch64'], darwin);
    assert.deepEqual(manifest.platforms['darwin-x86_64'], darwin);
    assert.ok(!Number.isNaN(Date.parse(manifest.pub_date)), 'pub_date es una fecha ISO');
    for (const p of Object.values(manifest.platforms)) {
      assert.equal(typeof p.signature, 'string');
      assert.ok(p.signature.length > 0, 'firma no vacía');
      assert.equal(typeof p.url, 'string');
      assert.ok(/^https:\/\//.test(p.url), 'URL https');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
