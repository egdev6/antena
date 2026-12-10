#!/usr/bin/env node
// Copia Node a src-tauri/binaries/ con el nombre que Tauri espera para el sidecar
// (node-<target-triple>[.exe]). Así la app instalada no necesita Node en el sistema.
//   pnpm desktop:node            copia el Node local (en CI verifica el ejecutable de Windows x64)
//   pnpm desktop:node:universal  macOS: descarga los binarios oficiales arm64 y x64 de nodejs.org
//                                por arquitectura, con verificación de SHA-256; nunca el Node local.
// Este script también crea node-universal-apple-darwin con lipo: el bundler de Tauri exige ese
// sidecar universal (no une los por-arquitectura), además del par que usa cada compilación.
// Usa Node 24 o superior (el mismo que pide el servidor). En CI verifica el ejecutable de Windows x64
// contra SHASUMS256.txt oficial antes de copiarlo; macOS copia el Node de setup-node sin red;
// cualquier otra plataforma falla en CI. Fuera de CI conserva la copia local sin red. En
// macOS universal, ambos binarios descargados se verifican siempre, también fuera de CI.
// ANTENA_NODE_DIST apunta las descargas universales a otro origen HTTP(S) (p. ej. un mirror
// con los tarballs y SHASUMS256.txt) para pruebas; por defecto, nodejs.org. Solo HTTP(S):
// el fetch nativo de Node no admite file://. El sidecar universal usa una versión fija de
// Node 24 (LTS), nunca el Node con el que se ejecuta el script.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) { console.error(`Hace falta Node 24 o superior (tienes ${process.version}).`); process.exit(1); }

const fail = message => { console.error(`✗ ${message}`); process.exit(1); };
const run = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, error => (error ? reject(error) : resolve()));
});

const UNIVERSAL = process.argv.includes('--universal');

// Convierte un fallo en excepción para que los finally de limpieza corran antes de salir.
function failThrow(message) { throw new Error(message); }

// Sidecar universal de macOS: extrae los binarios oficiales de nodejs.org por arquitectura
// (aarch64 y x86_64), los instala con el triple de cada una (los usa cada pasada de compilación)
// y crea node-universal-apple-darwin con lipo (lo exige el empaquetado universal). Nunca usa el Node local.
// La base de descargas se puede apuntar a otro origen HTTP(S) en las pruebas (ANTENA_NODE_DIST).
// El sidecar universal se fija a una versión exacta de Node 24 (LTS): el mínimo de macOS 13.5
// se eligió para Node 24, y empaquetar el Node del runner (p. ej. v26) cambiaría ese requisito.
const UNIVERSAL_NODE_VERSION = 'v24.24.0';
const DIST = (process.env.ANTENA_NODE_DIST || `https://nodejs.org/dist/${UNIVERSAL_NODE_VERSION}`).replace(/\/$/, '');
const ARCH_TRIPLE = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' };

function expectedHash(sums, filename) {
  // Regla de main: se cuenta toda línea que termine en el archivo (aunque esté mal formada)
  // y se exige exactamente una, que además tenga formato válido. Un duplicado roto no se ignora.
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const entries = sums.split(/\r?\n/).filter(line => new RegExp(`\\s\\*?${escaped}$`).test(line));
  const expected = entries.length === 1 && entries[0].match(new RegExp(`^([0-9a-f]{64})  \\*?${escaped}$`, 'i'))?.[1].toLowerCase();
  return expected || null;
}

async function download(url, label) {
  let res;
  try { res = await fetch(url); }
  catch { fail(`No se pudo descargar ${label}.`); }
  if (!res.ok) fail(`No se pudo descargar ${label} (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

async function universal() {
  if (process.platform !== 'darwin') fail('El binario universal de Node solo se puede crear en macOS (darwin).');
  const sums = await download(`${DIST}/SHASUMS256.txt`, `SHASUMS256.txt de Node ${UNIVERSAL_NODE_VERSION}`).then(b => b.toString('utf8'));
  const tarballs = [];
  for (const arch of ['arm64', 'x64']) {
    const filename = `node-${UNIVERSAL_NODE_VERSION}-darwin-${arch}.tar.gz`;
    const expected = expectedHash(sums, filename);
    if (!expected) failThrow(`SHASUMS256.txt no contiene una única entrada válida para ${filename}.`);
    const tarball = await download(`${DIST}/${filename}`, filename);
    const actual = createHash('sha256').update(tarball).digest('hex');
    if (actual !== expected) failThrow(`SHA-256 de ${filename} no coincide con SHASUMS256.txt.`);
    tarballs.push({ arch, filename, tarball });
  }
  const binariesDir = path.join(ROOT, 'src-tauri', 'binaries');
  await mkdir(binariesDir, { recursive: true });
  // El temporal vive dentro de src-tauri/binaries (mismo volumen): un rename desde
  // os.tmpdir() fallaría con EXDEV si el repositorio está en otro disco.
  const tmp = await mkdtemp(path.join(binariesDir, '.node-universal-'));
  try {
    // Prepara ambos binarios en el temporal y solo al final los instala por rename:
    // un fallo a mitad de camino no deja un par de sidecars mixto en src-tauri/binaries.
    const staged = [];
    for (const { arch, filename, tarball } of tarballs) {
      const tarballPath = path.join(tmp, filename);
      const outDir = path.join(tmp, arch);
      await writeFile(tarballPath, tarball);
      await mkdir(outDir, { recursive: true });
      const root = `node-${UNIVERSAL_NODE_VERSION}-darwin-${arch}`;
      try { await run('tar', ['-xzf', tarballPath, '-C', outDir, `${root}/bin/node`]); }
      catch { failThrow(`No se pudo extraer bin/node de ${filename}.`); }
      const stagedPath = path.join(tmp, `node-${ARCH_TRIPLE[arch]}`);
      await copyFile(path.join(outDir, root, 'bin', 'node'), stagedPath);
      await chmod(stagedPath, 0o755);
      staged.push({ stagedPath, arch });
    }
    // El bundler de Tauri NO une los sidecars por arquitectura: para universal-apple-darwin
    // exige node-universal-apple-darwin ya universal, además del par por-arquitectura que
    // resuelve cada pasada de compilación. Se crea con lipo de los dos binarios verificados.
    const universalStaged = path.join(tmp, 'node-universal-apple-darwin');
    try { await run('lipo', ['-create', ...staged.map(s => s.stagedPath), '-output', universalStaged]); }
    catch { failThrow('No se pudo crear el sidecar universal con lipo.'); }
    await chmod(universalStaged, 0o755);
    // Los tres se instalan juntos o no se instala ninguno: si algo falla a mitad, se retiran.
    const installs = [
      ...staged.map(({ stagedPath, arch }) => ({ from: stagedPath, to: path.join(binariesDir, `node-${ARCH_TRIPLE[arch]}`) })),
      { from: universalStaged, to: path.join(binariesDir, 'node-universal-apple-darwin') },
    ];
    try {
      for (const { from, to } of installs) await rename(from, to);
    } catch (error) {
      try {
        await Promise.all(installs.map(({ to }) => rm(to, { force: true })));
      } catch {
        // Si la limpieza falla, no tapa el error original.
        throw error;
      }
      throw new Error(`${error.message} (se retiraron los destinos, incluido un par anterior que funcionaba; vuelve a ejecutar pnpm desktop:node:universal)`);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  const mb = tarballs.map(t => (t.tarball.length / 1048576).toFixed(0)).join(' + ');
  console.log(`Node ${UNIVERSAL_NODE_VERSION} universal: sidecars oficiales arm64 + x64 y universal (lipo) en src-tauri/binaries (${mb} MB en tarballs)`);
}

function triple() {
  try {
    const out = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
    const m = out.match(/^host:\s*(\S+)/m);
    if (m) return m[1];
  } catch { /* sin Rust: se deduce de la plataforma */ }
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch];
  if (!arch) throw new Error('Arquitectura no soportada: ' + process.arch);
  if (process.platform === 'win32') return `${arch}-pc-windows-msvc`;
  if (process.platform === 'darwin') return `${arch}-apple-darwin`;
  return `${arch}-unknown-linux-gnu`;
}

async function copyLocal() {
  const t = triple();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const dest = path.join(ROOT, 'src-tauri', 'binaries', `node-${t}${ext}`);
  let verified;
  const ci = process.env.CI && process.env.CI !== 'false';
  if (ci && process.platform === 'win32' && process.arch === 'x64') {
    const filename = 'win-x64/node.exe';
    let res;
    try { res = await fetch(`https://nodejs.org/dist/${process.version}/SHASUMS256.txt`); }
    catch { fail(`No se pudo descargar SHASUMS256.txt de Node ${process.version}.`); }
    if (!res.ok) fail(`No se pudo descargar SHASUMS256.txt de Node ${process.version} (${res.status}).`);
    const expected = expectedHash(await res.text(), filename);
    if (!expected) fail(`SHASUMS256.txt no contiene una única entrada válida para ${filename}.`);
    verified = await readFile(process.execPath);
    const actual = createHash('sha256').update(verified).digest('hex');
    if (actual !== expected) fail(`SHA-256 de Node ${process.version} no coincide con SHASUMS256.txt (${filename}).`);
  }
  else if (ci && process.platform !== 'darwin') fail('La verificación de Node en CI solo admite Windows x64 (y copia sin red en macOS).');
  await mkdir(path.dirname(dest), { recursive: true });
  if (verified) await writeFile(dest, verified);
  else await copyFile(process.execPath, dest);
  if (!ext) await chmod(dest, 0o755);
  const mb = ((await stat(dest)).size / 1048576).toFixed(0);
  console.log(`Node ${process.version} copiado a ${path.relative(ROOT, dest)} (${mb} MB)`);
}

if (UNIVERSAL) { try { await universal(); } catch (error) { fail(error.message); } }
else await copyLocal();
