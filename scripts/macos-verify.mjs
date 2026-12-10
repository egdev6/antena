// Mismo control antes de empaquetar el updater y sobre la app montada en resume.
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';

const team = 'SRD8T33RU5';
const architectures = ['arm64', 'x86_64'];
const entitlements = [
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.disable-library-validation',
];
const options = { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 };
function run(command, args, { input, encoding = 'utf8' } = {}) {
  try { return execFileSync(command, args, { ...options, encoding, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); }
  catch { throw new Error(`Falló ${command} ${args[0]} (${args.at(-1)}).`); }
}
function plist(args, input) {
  return JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', ...args], { input }));
}
function verifySignature(target, executable = false) {
  run('codesign', ['--verify', '--deep', '--strict', ...(executable ? ['--all-architectures'] : []), target]);
  for (const arch of executable ? architectures : [null]) {
    const result = spawnSync('codesign', ['--display', '--verbose=4', ...(arch ? ['--architecture', arch] : []), target], options);
    // codesign -d escribe sus datos de firma en stderr, incluso al tener éxito.
    const signature = result.stderr;
    if (result.status !== 0 || !/^Authority=Developer ID Application: .+ \(SRD8T33RU5\)$/m.test(signature) ||
      !signature.split(/\r?\n/).includes(`TeamIdentifier=${team}`)) {
      throw new Error(`Firma Developer ID Application inesperada en ${path.basename(target)} (equipo ${team}).`);
    }
    if (executable && !/^CodeDirectory .* flags=0x[0-9a-f]+\([^)]*\bruntime\b[^)]*\)/m.test(signature)) {
      throw new Error(`Falta runtime endurecido en ${path.basename(target)} (${arch}).`);
    }
  }
}
function checked(target, directory = false) {
  const stat = lstatSync(target);
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error(`Ruta de bundle inesperada: ${target}`);
  return target;
}
function verifyApp(app) {
  checked(app, true);
  const contents = checked(path.join(app, 'Contents'), true);
  const binaries = checked(path.join(contents, 'MacOS'), true);
  const node = checked(path.join(binaries, 'node'));
  const info = plist([checked(path.join(contents, 'Info.plist'))]);
  if (info.CFBundleIdentifier !== 'es.egdev.antena' || !process.env.VERSION || info.CFBundleShortVersionString !== process.env.VERSION) {
    throw new Error('El identificador o la versión de la app no coincide con la release.');
  }
  run('lipo', [node, '-verify_arch', ...architectures]);
  verifySignature(app, true);
  verifySignature(node, true);
  for (const arch of architectures) {
    const embedded = run('codesign', ['--display', '--architecture', arch, '--xml', '--entitlements', '-', node], { encoding: 'buffer' });
    const grants = plist(['-'], embedded);
    if (Object.keys(grants).length !== entitlements.length || !entitlements.every(key => grants[key] === true)) {
      throw new Error('Los entitlements del sidecar Node no son los tres esperados.');
    }
  }
}

try {
  const [kind, target] = process.argv.slice(2);
  if (kind === 'app' && target) verifyApp(path.resolve(target));
  else if (kind === 'dmg' && target) verifySignature(checked(path.resolve(target)));
  else throw new Error('Uso: macos-verify.mjs app|dmg <ruta>');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
