// Parse the restricted YAML used by the release workflow; reject unsupported constructs instead
// of silently treating anchors, aliases or flow collections as plain scalars. No YAML dependency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'release.yml');
const CLI = path.join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');

function parseYaml(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  const indent = line => line.length - line.trimStart().length;
  const skip = () => { while (i < lines.length && (!lines[i].trim() || /^\s*#/.test(lines[i]))) i++; };
  function scalar(text) {
    text = text.replace(/\s+#.*$/, '').trimEnd();
    if (/^[&*!\[{>]/.test(text)) throw new Error(`YAML no admitido: ${text}`);
    if (text.startsWith("'")) {
      assert.ok(text.endsWith("'"), `comillas incompletas: ${text}`);
      return text.slice(1, -1).replace(/''/g, "'");
    }
    if (text.startsWith('"')) return JSON.parse(text);
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (text === 'null' || text === '~') return null;
    return text;
  }
  function pair(obj, text, level) {
    const m = /^([\w-]+):(?:\s+(.*))?$/.exec(text);
    assert.ok(m, `entrada YAML no admitida: ${text}`);
    const [, key, value] = m;
    assert.ok(!Object.hasOwn(obj, key), `clave YAML duplicada: ${key}`);
    if (value === '|' || value === '|-') {
      const content = [];
      while (i < lines.length && (!lines[i].trim() || indent(lines[i]) > level)) {
        content.push(lines[i].trim() ? lines[i].slice(level + 2) : '');
        i++;
      }
      obj[key] = content.join('\n');
    } else if (value === undefined) {
      skip();
      obj[key] = i < lines.length && indent(lines[i]) > level ? block(indent(lines[i])) : null;
    } else {
      obj[key] = scalar(value);
    }
  }
  function block(level) {
    skip();
    const sequence = lines[i].slice(level).startsWith('- ');
    const result = sequence ? [] : {};
    while (i < lines.length) {
      skip();
      if (i >= lines.length || indent(lines[i]) < level) break;
      assert.equal(indent(lines[i]), level, `sangría YAML inesperada: ${lines[i]}`);
      const text = lines[i++].slice(level);
      if (!sequence) {
        pair(result, text, level);
      } else {
        assert.ok(text.startsWith('- '), `elemento YAML esperado: ${text}`);
        const body = text.slice(2);
        if (!/^[\w-]+:(\s|$)/.test(body)) {
          // elemento escalar de una secuencia (p. ej. needs: en bloque): tal cual, sin clave
          result.push(scalar(body));
          continue;
        }
        const item = {};
        pair(item, body, level + 2);
        skip();
        while (i < lines.length && indent(lines[i]) === level + 2) {
          const child = lines[i++].slice(level + 2);
          pair(item, child, level + 2);
          skip();
        }
        result.push(item);
      }
    }
    return result;
  }
  const result = block(0);
  skip();
  assert.equal(i, lines.length);
  return result;
}

const workflow = () => parseYaml(readFileSync(WORKFLOW, 'utf8'));
const step = (steps, name) => {
  const found = steps.filter(s => s.name === name);
  assert.equal(found.length, 1, `un paso «${name}»`);
  return found[0];
};

test('release: YAML aísla build y firma en runners y permisos distintos', () => {
  const yml = workflow();
  // #245: un job por plataforma (Windows y macOS) y un job de firma que los junta
  assert.deepEqual(Object.keys(yml.jobs), ['build-windows', 'build-macos', 'sign-and-release']);
  const win = yml.jobs['build-windows'];
  const mac = yml.jobs['build-macos'];
  const release = yml.jobs['sign-and-release'];
  assert.deepEqual(Object.keys(yml.on), ['workflow_dispatch']);
  assert.equal(yml.on.workflow_dispatch.inputs.version.required, true);
  assert.equal(win['runs-on'], 'windows-2022');
  assert.equal(mac['runs-on'], 'macos-15');
  assert.equal(release['runs-on'], 'windows-2022');
  for (const build of [win, mac]) {
    assert.equal(build.environment, undefined);
    assert.equal(build.permissions.contents, 'read');
    assert.deepEqual(build.env, { VERSION: '${{ inputs.version }}' });
    assert.equal(build.steps[0].name, 'Solo desde main');
    assert.equal(build.steps[0].if, "github.ref != 'refs/heads/main'");
  }
  assert.deepEqual(release.needs, ['build-windows', 'build-macos']);
  // #245: un fallo de macOS no bloquea la release de Windows; los pasos de macOS se omiten.
  assert.equal(release.if, "${{ always() && needs.build-windows.result == 'success' }}");
  for (const nombre of ['Descargar la app de macOS sin firmar', 'Localizar la app de macOS para firma', 'Firmar el actualizador de macOS', 'Comprobar la firma del actualizador de macOS']) {
    assert.equal(step(release.steps, nombre).if, "${{ needs.build-macos.result == 'success' }}", `${nombre} se omite si macOS falla`);
  }
  assert.equal(step(release.steps, 'Manifiesto del updater (latest.json)').env.MAC_OK, '${{ needs.build-macos.result }}');
  assert.equal(release.environment, 'PROD-release');
  assert.equal(release.permissions.contents, 'write');
  assert.deepEqual(release.env, { VERSION: '${{ inputs.version }}' });
  assert.deepEqual(release.steps.map(s => s.name), [
    'Node', 'La release sigue sin existir', 'Descargar el instalador sin firmar',
    'Descargar la app de macOS sin firmar', 'Localizar el instalador para firma',
    'Localizar la app de macOS para firma', 'Preparar signer verificado',
    'Secreto de firma del updater', 'Firmar el instalador', 'Comprobar firma del updater',
    'Firmar el actualizador de macOS', 'Comprobar la firma del actualizador de macOS',
    'Manifiesto del updater (latest.json)', 'Conservar los instaladores', 'Borrador de release',
  ]);
  assert.deepEqual(release.steps.filter(s => s.uses).map(s => s.uses), [
    'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
    'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093',
    'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093',
    'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
  ]);
  for (const build of [win, mac]) {
    assert.doesNotMatch(JSON.stringify(build), /TAURI_SIGNING_PRIVATE_KEY|secrets\./);
  }
  for (const env of [yml.env, win.env, mac.env, release.env]) {
    assert.ok(!Object.keys(env || {}).some(k => /^TAURI_SIGNING_PRIVATE_KEY/.test(k)), 'sin secretos heredados');
  }
  for (const build of [win, mac]) assert.match(step(build.steps, 'Node').with['node-version'], /^\d+\.\d+\.\d+$/);
  // el job de Windows no cambia: mismo panel, misma compilación con la clave fuera del build
  assert.equal(step(win.steps, 'Node empaquetado con la app').env.CI, 'true');
  const panel = step(win.steps, 'Compilar el panel');
  const compile = step(win.steps, 'Compilar el instalador');
  assert.equal(panel.run, 'pnpm app:build');
  assert.equal(compile.run, `pnpm exec tauri build --config '{"build":{"beforeBuildCommand":null},"bundle":{"createUpdaterArtifacts":false}}' -- --locked`);
  assert.ok(win.steps.indexOf(panel) < win.steps.indexOf(compile));
  const upload = step(win.steps, 'Conservar el instalador sin firmar');
  assert.equal(upload.with.name, 'antena-windows-unsigned');
  assert.match(upload.with.path, /\$\{\{ steps\.unsigned\.outputs\.path \}\}/);
  assert.match(upload.with.path, /docs\/releases\/v\$\{\{ inputs\.version \}\}\.md/);
  assert.equal(upload.with['if-no-files-found'], 'error');
  const download = step(release.steps, 'Descargar el instalador sin firmar');
  assert.equal(download.with.name, upload.with.name);
  assert.equal(download.with.path, '${{ runner.temp }}/antena-unsigned');
  assert.equal(step(release.steps, 'Conservar los instaladores').with.name, 'antena-release-files');
  assert.ok(!release.steps.some(s => /actions\/checkout@/.test(s.uses || '')), 'sin checkout en la firma');
  for (const s of release.steps) {
    assert.doesNotMatch(s.run || '', /\b(?:pnpm|npm|npx|cargo)\b/, `sin paquetes del repo en «${s.name}»`);
    assert.doesNotMatch(s.run || '', /node\s+scripts\//, `sin scripts del repo en «${s.name}»`);
    assert.doesNotMatch(s.run || '', /\b(?:GITHUB_ENV|GITHUB_PATH|NODE_OPTIONS|BASH_ENV)\b/, `sin contaminar el entorno en «${s.name}»`);
    const usesKey = Object.keys(s.env || {}).some(k => /^TAURI_SIGNING_PRIVATE_KEY/.test(k));
    if (usesKey || JSON.stringify(s).includes('secrets.TAURI_SIGNING_PRIVATE_KEY')) {
      assert.ok(['Secreto de firma del updater', 'Firmar el instalador', 'Firmar el actualizador de macOS'].includes(s.name), s.name);
    }
  }
  const guards = [step(win.steps, 'La release no existe todavía'), step(mac.steps, 'La release no existe todavía'), step(release.steps, 'La release sigue sin existir')];
  for (const guard of guards) {
    assert.match(guard.run, /gh release view "v\$VERSION"/);
    assert.match(guard.run, /git ls-remote --exit-code --tags/);
    assert.match(guard.run, /refs\/tags\/v\$VERSION/);
    assert.match(guard.run, /\$status" -ne 2/);
    assert.match(guard.run, /exit 1/);
  }
});

test('release: las guardas rechazan releases y tags existentes y fallan cerradas ante errores', () => {
  const yml = workflow();
  const guards = [
    step(yml.jobs['build-windows'].steps, 'La release no existe todavía'),
    step(yml.jobs['build-macos'].steps, 'La release no existe todavía'),
    step(yml.jobs['sign-and-release'].steps, 'La release sigue sin existir'),
  ];
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe') : '/bin/bash';
  const dir = mkdtempSync(path.join(tmpdir(), 'antena-release-guard-'));
  const calls = path.join(dir, 'git-calls');
  try {
    for (const guard of guards) {
      for (const row of [
        { gh: 0, git: 2, status: 1, out: '::error::Ya existe la release v1.2.3 (borrador o publicada).\n', called: false },
        { gh: 1, git: 0, status: 1, out: '::error::Ya existe el tag v1.2.3.\n', called: true },
        { gh: 1, git: 128, status: 1, out: '::error::No se pudo comprobar el tag v1.2.3.\n', called: true },
        { gh: 1, git: 2, status: 0, out: '', called: true },
      ]) {
        writeFileSync(calls, '');
        const prefix = 'gh() { return "$GH_STATUS"; }\ngit() { printf "%s\\n" "$*" >> "$CALLS"; return "$GIT_STATUS"; }\n';
        const r = spawnSync(bash, ['-e', '-o', 'pipefail', '-c', prefix + guard.run], {
          encoding: 'utf8', timeout: 60_000,
          // HOME: on the hosted macOS runner a Homebrew shim on PATH writes «$HOME must be set to run brew» to stderr without it (#407).
          env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, VERSION: '1.2.3', GITHUB_REPOSITORY: 'egdev6/antena', GH_STATUS: String(row.gh), GIT_STATUS: String(row.git), CALLS: calls },
        });
        assert.equal(r.status, row.status, r.stderr);
        assert.equal(r.stdout, row.out);
        assert.equal(r.stderr, '');
        assert.equal(readFileSync(calls, 'utf8'), row.called ? 'ls-remote --exit-code --tags https://github.com/egdev6/antena.git refs/tags/v1.2.3\n' : '');
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('release: el signer independiente está fijado al CLI y a las integridades del lockfile', () => {
  const steps = workflow().jobs['sign-and-release'].steps;
  const prepare = step(steps, 'Preparar signer verificado');
  const version = JSON.parse(readFileSync(path.join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'package.json'), 'utf8')).version;
  const lock = readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8');
  for (const pkg of ['cli', 'cli-win32-x64-msvc']) {
    const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const entry = lock.match(new RegExp(`'@tauri-apps/${escaped}@${version}':\\n\\s+resolution: \\{integrity: (sha512-[^}]+)\\}`));
    assert.ok(entry, `integridad de ${pkg} en lockfile`);
    assert.ok(prepare.run.includes(entry[1]), `integridad fijada de ${pkg}`);
    assert.ok(prepare.run.includes(`https://registry.npmjs.org/@tauri-apps/${pkg}/-/${pkg}-${version}.tgz`));
  }
  assert.match(prepare.run, /createHash\('sha512'\)/);
  assert.match(prepare.run, /tar -xzf/);
  // GNU tar (Git Bash on the Windows runner) reads «D:\\…» in -f as a remote host: archives must be relative.
  const tarLines = prepare.run.split('\n').filter(l => /^\s*tar\s/.test(l));
  assert.equal(tarLines.length, 2);
  for (const l of tarLines) assert.match(l, /^\s*tar -xzf [\w.-]+\.tgz -C [\w@./-]+ --strip-components=1$/, `tar must read a bare relative archive: ${l.trim()}`);
  const locate = step(steps, 'Localizar el instalador para firma');
  const sign = step(steps, 'Firmar el instalador');
  const check = step(steps, 'Comprobar firma del updater');
  const signMac = step(steps, 'Firmar el actualizador de macOS');
  const checkMac = step(steps, 'Comprobar la firma del actualizador de macOS');
  const manifest = step(steps, 'Manifiesto del updater (latest.json)');
  assert.equal(sign.shell, 'bash');
  assert.deepEqual(sign.env, {
    TAURI_SIGNING_PRIVATE_KEY: '${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}',
    EXE: '${{ steps.exe.outputs.path }}',
  });
  assert.equal(sign.run, 'node "$RUNNER_TEMP/tauri-signer/node_modules/@tauri-apps/cli/tauri.js" signer sign --app-version "$VERSION" "$EXE"');
  assert.equal(check.env.EXE, '${{ steps.exe.outputs.path }}');
  assert.match(check.run, /test -s "\$EXE\.sig"/);
  // macOS usa la misma clave minisign (el .sig del .app.tar.gz), no la firma de Apple (#244)
  assert.deepEqual(signMac.env, {
    TAURI_SIGNING_PRIVATE_KEY: '${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}',
    TGZ: '${{ steps.mac.outputs.tgz }}',
  });
  assert.equal(signMac.run, 'node "$RUNNER_TEMP/tauri-signer/node_modules/@tauri-apps/cli/tauri.js" signer sign --app-version "$VERSION" "$TGZ"');
  assert.equal(checkMac.env.TGZ, '${{ steps.mac.outputs.tgz }}');
  assert.match(checkMac.run, /test -s "\$TGZ\.sig"/);
  assert.ok(steps.indexOf(prepare) < steps.indexOf(sign));
  assert.ok(steps.indexOf(locate) < steps.indexOf(sign));
  assert.ok(steps.indexOf(sign) < steps.indexOf(check));
  assert.ok(steps.indexOf(check) < steps.indexOf(signMac) && steps.indexOf(signMac) < steps.indexOf(checkMac), 'la firma de macOS va tras la de Windows');
  assert.ok(steps.indexOf(checkMac) < steps.indexOf(manifest));
  assert.match(manifest.run, /readFileSync\(`\$\{EXE\}\.sig`, 'utf8'\)/);
  assert.match(manifest.run, /readFileSync\(`\$\{TGZ\}\.sig`, 'utf8'\)/);
});

test('release: el job de macOS compila la app universal y empaqueta el .app.tar.gz del actualizador', () => {
  const mac = workflow().jobs['build-macos'];
  const rust = step(mac.steps, 'Targets de Rust universales');
  const node = step(mac.steps, 'Node empaquetado con la app');
  const build = step(mac.steps, 'Compilar la app y el dmg de macOS');
  assert.equal(rust.run, 'rustup target add aarch64-apple-darwin x86_64-apple-darwin');
  assert.ok(mac.steps.indexOf(rust) < mac.steps.indexOf(build), 'los targets universales se instalan antes de compilar');
  assert.equal(node.run, 'pnpm desktop:node:universal');
  assert.equal(node.env.CI, 'true');
  assert.equal(build.run, 'pnpm desktop:build:mac');
  assert.ok(mac.steps.indexOf(node) < mac.steps.indexOf(build));
  const locate = step(mac.steps, 'Localizar la app y el dmg');
  assert.match(locate.run, /bundle\/macos\/antena\.app/);
  assert.match(locate.run, /antena_"\$VERSION"_universal\.dmg/);
  assert.match(locate.run, /test -d "\$app"/);
  assert.match(locate.run, /test -f "\$dmg"/);
  const tgz = step(mac.steps, 'Empaquetar el actualizador (.app.tar.gz)');
  // como el bundler de Tauri: el .app en la raíz del tar.gz y sin metadatos de macOS (entradas ._)
  assert.equal(tgz.env.APP, '${{ steps.mac.outputs.app }}');
  assert.match(tgz.run, /COPYFILE_DISABLE=1 tar --no-mac-metadata -czf antena\.app\.tar\.gz antena\.app/);
  assert.match(tgz.run, /test -s antena\.app\.tar\.gz/);
  const upload = step(mac.steps, 'Conservar la app de macOS sin firmar');
  assert.equal(upload.with.name, 'antena-macos-unsigned');
  assert.match(upload.with.path, /\$\{\{ steps\.mac\.outputs\.app \}\}\.tar\.gz/);
  assert.match(upload.with.path, /\$\{\{ steps\.mac\.outputs\.dmg \}\}/);
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.equal(upload.with['retention-days'], '14');
  // la firma de Apple (#244) queda fuera: ni secretos ni notarización en el job de macOS
  assert.doesNotMatch(JSON.stringify(mac), /secrets\.|APPLE_/);
});

test('release: el borrador junta Windows y macOS y latest.json lleva las tres plataformas', () => {
  const release = workflow().jobs['sign-and-release'];
  const download = step(release.steps, 'Descargar la app de macOS sin firmar');
  assert.equal(download.with.name, 'antena-macos-unsigned');
  assert.equal(download.with.path, '${{ runner.temp }}/antena-macos');
  const locate = step(release.steps, 'Localizar la app de macOS para firma');
  assert.match(locate.run, /antena-macos\/macos\/antena\.app\.tar\.gz/);
  assert.match(locate.run, /antena_"\$VERSION"_universal\.dmg/);
  const manifest = step(release.steps, 'Manifiesto del updater (latest.json)');
  assert.match(manifest.run, /'windows-x86_64'/);
  assert.match(manifest.run, /'darwin-aarch64': darwin/);
  assert.match(manifest.run, /'darwin-x86_64': darwin/, 'el .app.tar.gz universal sirve a las dos arquitecturas');
  const borrador = step(release.steps, 'Borrador de release');
  assert.match(borrador.run, /gh release create "v\$VERSION" "\$EXE" "\$EXE\.sig" "\$DMG" "\$TGZ" "\$TGZ\.sig" latest\.json/);
  assert.match(borrador.run, /--draft/);
  assert.deepEqual(borrador.env, {
    GH_TOKEN: '${{ github.token }}',
    EXE: '${{ steps.exe.outputs.path }}',
    TGZ: '${{ steps.mac.outputs.tgz }}',
    DMG: '${{ steps.mac.outputs.dmg }}',
    MAC_OK: '${{ needs.build-macos.result }}',
  });
  // con macOS caído, el borrador sale solo con los archivos de Windows (rama else del if).
  assert.match(borrador.run, /gh release create "v\$VERSION" "\$EXE" "\$EXE\.sig" latest\.json --draft/);
});

function signerFixture(mode) {
  const prepare = step(workflow().jobs['sign-and-release'].steps, 'Preparar signer verificado').run;
  const script = prepare.match(/node --input-type=module - <<'NODE'\n([\s\S]*?)\nNODE/)?.[1];
  assert.ok(script, 'script de verificación del workflow');
  const hash = 'sha512-' + createHash('sha512').update('synthetic-package').digest('base64');
  const dir = mkdtempSync(path.join(tmpdir(), 'antena-release-signer-'));
  const signer = path.join(dir, 'tauri-signer');
  mkdirSync(signer);
  writeFileSync(path.join(signer, 'cli.tgz'), 'original');
  const preload = path.join(dir, 'preload.mjs');
  const log = path.join(dir, 'requests');
  writeFileSync(preload, `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async url => {
  appendFileSync(process.env.REQUEST_LOG, url + '\\n');
  const addon = url.includes('cli-win32-x64-msvc');
  if (process.env.MODE === 'http' && !addon) return new Response('', { status: 503 });
  const tampered = process.env.MODE === (addon ? 'addon' : 'cli');
  return new Response(tampered ? 'tampered-package' : 'synthetic-package');
};
`);
  const run = () => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, '--input-type=module', '-'], {
    input: script.replace(/sha512-[A-Za-z0-9+/=]+/g, hash), encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, RUNNER_TEMP: dir, REQUEST_LOG: log, MODE: mode },
  });
  return { dir, signer, log, run };
}

test('release: bootstrap del signer verifica ambos paquetes antes de guardarlos', () => {
  const f = signerFixture('ok');
  try {
    const r = f.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'Signer de Tauri 2.12.3 verificado.\n');
    assert.equal(r.stderr, '');
    assert.equal(readFileSync(path.join(f.signer, 'cli.tgz'), 'utf8'), 'synthetic-package');
    assert.equal(readFileSync(path.join(f.signer, 'cli-win32-x64-msvc.tgz'), 'utf8'), 'synthetic-package');
    assert.equal(readFileSync(f.log, 'utf8').trim().split('\n').length, 2);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('release: bootstrap rechaza paquetes alterados o no disponibles sin guardar nada', () => {
  for (const { mode, error, requests } of [
    { mode: 'cli', error: '✗ SHA-512 no coincide para cli.tgz.\n', requests: 1 },
    { mode: 'addon', error: '✗ SHA-512 no coincide para cli-win32-x64-msvc.tgz.\n', requests: 2 },
    { mode: 'http', error: '✗ No se pudo descargar cli.tgz (503).\n', requests: 1 },
  ]) {
    const f = signerFixture(mode);
    try {
      const r = f.run();
      assert.equal(r.status, 1);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, error);
      assert.equal(readFileSync(path.join(f.signer, 'cli.tgz'), 'utf8'), 'original');
      assert.throws(() => readFileSync(path.join(f.signer, 'cli-win32-x64-msvc.tgz')), { code: 'ENOENT' });
      assert.equal(readFileSync(f.log, 'utf8').trim().split('\n').length, requests);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test('tauri signer produce un .sig con la versión usando una clave sintética', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'antena-signer-'));
  try {
    const key = path.join(dir, 'synthetic.key');
    const exe = path.join(dir, 'antena_1.2.3_x64-setup.exe');
    writeFileSync(exe, 'synthetic installer');
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
    const generate = spawnSync(process.execPath, [CLI, 'signer', 'generate', '--ci', '-p', 'synthetic-password', '-w', key], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(generate.status, 0, generate.stderr);
    const sign = spawnSync(process.execPath, [CLI, 'signer', 'sign', '--app-version', '1.2.3', exe], {
      cwd: dir, encoding: 'utf8', timeout: 60_000,
      env: { ...env, TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, 'utf8'), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'synthetic-password' },
    });
    assert.equal(sign.status, 0, sign.stderr);
    const signature = readFileSync(`${exe}.sig`, 'utf8').trim();
    assert.ok(signature.length > 0);
    assert.match(Buffer.from(signature, 'base64').toString('utf8'), /trusted comment:.*1\.2\.3/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// #245: el manifiesto se ejecuta tal cual sobre unos .sig falsos. Con MAC_OK=success lleva las
// tres plataformas; con MAC_OK=failure solo Windows y ni siquiera lee el .sig de macOS, para que
// un fallo del build de macOS no bloquee la release de Windows.
function manifestFixture(macOk, { macSig = true } = {}) {
  const run = step(workflow().jobs['sign-and-release'].steps, 'Manifiesto del updater (latest.json)').run;
  const script = run.match(/node --input-type=module - <<'NODE'\n([\s\S]*?)\nNODE/)?.[1];
  assert.ok(script, 'script del manifiesto');
  const dir = mkdtempSync(path.join(tmpdir(), 'antena-release-manifest-'));
  mkdirSync(path.join(dir, 'docs', 'releases'), { recursive: true });
  writeFileSync(path.join(dir, 'docs', 'releases', 'v1.2.3.md'), '# notas\nhola\n');
  const exe = path.join(dir, 'antena_1.2.3_x64-setup.exe');
  writeFileSync(exe + '.sig', 'firma-win\n');
  const tgz = path.join(dir, 'antena.app.tar.gz');
  if (macSig) writeFileSync(tgz + '.sig', 'firma-mac\n');
  const exec = () => spawnSync(process.execPath, ['--input-type=module', '-'], {
    cwd: dir, input: script, encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, VERSION: '1.2.3', EXE: exe, TGZ: tgz, MAC_OK: macOk, GITHUB_REPOSITORY: 'egdev6/antena' },
  });
  return { dir, exec };
}

test('release: el manifiesto lleva las tres plataformas cuando el build de macOS terminó bien', () => {
  const f = manifestFixture('success');
  try {
    const r = f.exec();
    assert.equal(r.status, 0, r.stderr);
    const manifest = JSON.parse(readFileSync(path.join(f.dir, 'latest.json'), 'utf8'));
    assert.deepEqual(Object.keys(manifest.platforms), ['windows-x86_64', 'darwin-aarch64', 'darwin-x86_64']);
    const darwin = { signature: 'firma-mac', url: 'https://github.com/egdev6/antena/releases/download/v1.2.3/antena.app.tar.gz' };
    assert.deepEqual(manifest.platforms['darwin-aarch64'], darwin);
    assert.deepEqual(manifest.platforms['darwin-x86_64'], darwin);
    assert.equal(manifest.platforms['windows-x86_64'].signature, 'firma-win');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('release: con el build de macOS caído el manifiesto es solo Windows y no lee el .sig de macOS', () => {
  // sin .sig de macOS: si el script intentara leerlo, fallaría; debe salir 0 y solo Windows.
  const f = manifestFixture('failure', { macSig: false });
  try {
    const r = f.exec();
    assert.equal(r.status, 0, r.stderr);
    const manifest = JSON.parse(readFileSync(path.join(f.dir, 'latest.json'), 'utf8'));
    assert.deepEqual(Object.keys(manifest.platforms), ['windows-x86_64']);
    assert.equal(manifest.platforms['windows-x86_64'].signature, 'firma-win');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

// #245: dentro del workflow de release, una misma acción usada en varios pasos debe llevar el
// mismo SHA en todos (p. ej. download-artifact en la descarga de Windows y de macOS). Evita que
// un SHA mal copiado en un paso diverja del otro. No lee historial de git ni otros workflows.
test('release: cada acción fijada por SHA usa el mismo SHA en todos los pasos del workflow', () => {
  const src = readFileSync(WORKFLOW, 'utf8');
  const porAccion = new Map();
  for (const m of src.matchAll(/uses:\s*([\w.-]+\/[\w.-]+)@([0-9a-f]{40})/g)) {
    const [, action, sha] = m;
    if (!porAccion.has(action)) porAccion.set(action, new Set());
    porAccion.get(action).add(sha);
  }
  for (const [action, shas] of porAccion) {
    assert.equal(shas.size, 1, `${action} fijada con SHAs distintos en release.yml: ${[...shas].join(' | ')}`);
  }
});
