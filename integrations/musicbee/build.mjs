#!/usr/bin/env node
// Compiles mb_AntenaNowPlaying.dll with the C# compiler included in Windows (.NET Framework).
//   node integrations/musicbee/build.mjs [output directory]
// Works on Windows and from WSL; needs no SDK or packages.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(buildPlugin(process.argv[2])); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
