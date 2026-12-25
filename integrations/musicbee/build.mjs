#!/usr/bin/env node
// Compiles mb_AntenaNowPlaying.dll with the C# compiler included in Windows (.NET Framework)
// and packs it in mb_AntenaNowPlaying.zip, the file attached to releases.
//   node integrations/musicbee/build.mjs [output directory]
// Works on Windows and from WSL; needs no SDK or packages.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const win = process.platform === 'win32';
const windows = win ? (process.env.SystemRoot ?? 'C:\\Windows') : '/mnt/c/Windows';
const compilers = ['Framework64', 'Framework'].map(dir => path.join(windows, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe'));

export const compiler = compilers.find(file => existsSync(file)) ?? null;
/** csc.exe only understands Windows paths. */
export const windowsPath = file => win ? file : execFileSync('wslpath', ['-w', file], { encoding: 'utf8' }).trim();

export function buildPlugin(output = path.join(HERE, 'build')) {
  if (!compiler) throw new Error('No se encontró csc.exe de .NET Framework. Compila desde Windows o WSL.');
  const dir = path.resolve(output);
  mkdirSync(dir, { recursive: true });
  const sources = ['MusicBeeApi.cs', 'Plugin.cs', 'LoopbackHttp.cs'].map(name => windowsPath(path.join(HERE, name)));
  execFileSync(compiler, [
    '/nologo', '/target:library', '/platform:x86', '/langversion:5', '/codepage:65001', '/warnaserror+', '/optimize+',
    '/r:System.Web.Extensions.dll', `/out:${path.win32.join(windowsPath(dir), 'mb_AntenaNowPlaying.dll')}`, ...sources,
  ], { stdio: ['ignore', 'inherit', 'inherit'], timeout: 60_000, windowsHide: true });
  return path.join(dir, 'mb_AntenaNowPlaying.dll');
}

/** Writes a ZIP with only the DLL, stored uncompressed, for MusicBee's «Add Plugin» button. */
export function zipPlugin(dll) {
  const data = readFileSync(dll), name = Buffer.from(path.basename(dll));
  const entry = Buffer.alloc(26); // Fields shared by the local and central headers.
  entry.writeUInt16LE(20, 0); // ZIP version needed
  entry.writeUInt16LE(0x21, 8); // 1980-01-01: ZIP dates cannot be empty
  entry.writeUInt32LE(crc32(data), 10);
  entry.writeUInt32LE(data.length, 14);
  entry.writeUInt32LE(data.length, 18);
  entry.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), entry, name, data]);
  const central = Buffer.concat([Buffer.from('PK\x01\x02\x14\0'), entry, Buffer.alloc(14), name]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06');
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  const zip = dll.replace(/\.dll$/, '.zip');
  writeFileSync(zip, Buffer.concat([local, central, end]));
  return zip;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(zipPlugin(buildPlugin(process.argv[2]))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
