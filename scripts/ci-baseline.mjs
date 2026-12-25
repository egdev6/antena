#!/usr/bin/env node
// Política de CI ODD-24; no cambia la política de skips del baseline local.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseTap, SCHEMA } from './baseline.mjs';

export const REQUIRED_BROWSER_TESTS = [
  'prompter React: guardar una marca libera la cronología (Enter/blur, SSE y fallo)',
  'panel React: el aviso de configuración/secretos persiste, no finge guardado y se recupera sin recargar',
];

const WINDOWS_POSIX_SKIPS = [
  'POSIX-only: real app boot with POSIX file modes; Windows ACL equivalent in held-recovery-windows-storage.test.mjs',
  'POSIX-only: real SIGINT shutdown with POSIX file modes; Windows ACL equivalent in held-recovery-windows-storage.test.mjs',
  'POSIX filesystem contract; native Windows ACL equivalent in held-recovery-windows-storage.test.mjs',
  'Linux-only platform guard',
  // ensayos de ACL reales: un proceso elevado (runner alojado) no es dueño de sus ficheros con el SID
  // del usuario; en un Windows sin elevar sí se ejecutan (#83)
  'Requires a non-elevated Windows user: an elevated process (hosted runner) does not own its files with the user SID',
  // #87: POSIX-only test scenarios (inherited stdout after exit, ignoring SIGTERM)
  'POSIX inherited-stdout scenario; the Windows signal controller does not relay grandchild output after exit',
  'POSIX signals: Windows has no SIGTERM a process can ignore; forced termination is covered by the other close tests',
  // #132: unreadable channel-totals.json via chmod 000 (POSIX only; same code path as any read error)
  'POSIX file modes: chmod cannot make a file unreadable on Windows; the unreadable-file fallback is platform-independent and runs on Linux',
  // #173: owned Chrome shutdown signals the POSIX process group; Windows uses taskkill /T instead
  'POSIX process groups: Windows escalates the owned Chrome tree with taskkill instead of group signals',
  // #221: Windows (NTFS) filenames are UTF-16, so a non-UTF-8 media filename cannot exist there
  'POSIX filenames: Windows cannot create a non-UTF-8 media filename; the skip-and-report path runs on Linux',
];

// #407: APFS exige nombres de fichero UTF-8 válidos; el fixture no puede crear el nombre
// no-UTF-8 que ejercita el camino skip-and-report (que corre en Linux).
const DARWIN_APFS_SKIPS = [
  'APFS requires valid UTF-8 filenames (open fails with EILSEQ before the export code runs); the skip-and-report path runs on Linux',
];

export function checkCiBaseline(report, tap) {
  const errors = [], skips = [];
  if (report?.schema !== SCHEMA || report?.ok !== true || report?.runner?.exitCode !== 0) {
    errors.push('baseline ausente, inválido o no OK');
  }
  const parsed = parseTap(tap);
  if (parsed.plan !== parsed.tests.length) errors.push('plan raíz no coincide con los registros TAP');
  if (!parsed.complete || parsed.counts.total === 0 || parsed.counts.fail !== 0 ||
      parsed.counts.cancelled !== 0 || parsed.counts.todo !== 0) errors.push('TAP incompleto o con fallos, cancelaciones o TODO');
  for (const [key, value] of Object.entries(parsed.counts)) {
    if (report?.tests?.counts?.[key] !== value) errors.push(`JSON/TAP discrepan en ${key}`);
  }
  // Incluye directivas anidadas: el parser del baseline solo enumera la raíz.
  const lines = String(tap ?? '').split(/\r?\n/);
  const records = lines.flatMap((line, index) => {
    const match = /^\s*(ok|not ok) \d+ - (.*)$/.exec(line);
    if (!match) return [];
    const directive = /(?<!\\)#\s*(SKIP|TODO)\b\s*(.*)$/i.exec(match[2]);
    return [{ ok: match[1] === 'ok', name: directive ? match[2].slice(0, directive.index).trim() : match[2],
      directive: directive?.[1].toUpperCase(), reason: directive?.[2].trim() ?? '', index }];
  });
  const failures = [];
  for (const record of records) {
    if (!record.ok || record.directive === 'TODO') errors.push(`fallo o TODO en TAP: ${record.name}`);
    if (!record.ok) failures.push({ name: record.name, ...failureDetails(lines, record.index) });
  }
  for (const name of REQUIRED_BROWSER_TESTS) {
    const matches = records.filter(record => record.name === name);
    if (matches.length !== 1 || !matches[0].ok || matches[0].directive) errors.push(`regresión de navegador no ejecutada: ${name}`);
  }
  for (const record of records.filter(record => record.directive === 'SKIP')) {
    const ipv6 = record.reason === 'sin loopback IPv6 en este entorno';
    const windowsSymlink = report?.environment?.platform === 'win32' &&
      /^(?:alias symlink no soportado en esta plataforma|symlink de directorio no soportado en esta plataforma|symlink no soportado(?: en esta plataforma)?) \((?:EPERM|ENOTSUP)\)$/.test(record.reason);
    // Ensayos Windows reales (ACLs #47 y registrador de cursor): solo se ejecutan en win32;
    // fuera de Windows se omiten con estos motivos exactos, no son skips críticos.
    const windowsReal = report?.environment?.platform !== 'win32' &&
      (record.reason === 'Requires Windows PowerShell 5.1 and real NTFS ACLs; not established on Linux' ||
        record.reason === 'Requires real Windows/NTFS/PowerShell ACLs; NOT validated on Linux' ||
        record.reason === 'Requires Windows PowerShell 5.1 with piped standard streams' ||
        record.reason === 'Requires the Windows .NET Framework C# compiler (csc.exe)');
    // Contratos POSIX (#83): en win32 se omiten con estos motivos exactos; su equivalente
    // nativo es el ensayo real de ACL de Windows. Fuera de Windows nunca se omiten.
    const posixOnly = report?.environment?.platform === 'win32' && WINDOWS_POSIX_SKIPS.includes(record.reason);
    const darwinOnly = report?.environment?.platform === 'darwin' && DARWIN_APFS_SKIPS.includes(record.reason);
    const allowed = ipv6 || windowsSymlink || windowsReal || posixOnly || darwinOnly;
    skips.push({ name: record.name, reason: record.reason, allowed });
    if (!allowed) errors.push(`skip no permitido: ${record.name}`);
  }
  if (skips.length !== parsed.counts.skipped) errors.push('no se pudieron enumerar todos los skips');
  return { ok: errors.length === 0, errors, skips, failures };
}

// The YAML diagnostic block after a «not ok» line says where and why the test failed; CI only had
// the name. Keep it bounded so a huge stack or payload cannot flood the log.
const MAX_ERROR_LINES = 8;
const MAX_ERROR_CHARS = 1200;
// Node writes a one-line error the way util.inspect does: 'single', "double" when the text has a
// single quote, or `backticks` when it has both. Strip the quotes; keep anything else as written.
function unquote(value) {
  if (/^".*"$/.test(value)) { try { return JSON.parse(value); } catch { /* keep it raw */ } }
  const m = /^(['`])(.*)\1$/.exec(value);
  return m ? m[2] : value;
}
function failureDetails(lines, index) {
  const out = { location: '', error: '' };
  const open = /^(\s*)---\s*$/.exec(lines[index + 1] ?? '');
  if (!open) return out;
  const indent = open[1];
  for (let i = index + 2; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '...' || /^\s*(ok|not ok) \d+ - /.test(line)) break;
    const key = new RegExp(`^${indent}(location|error):\\s*(.*)$`).exec(line);
    if (!key) continue;
    if (key[1] === 'location') { out.location = unquote(key[2]).slice(0, 300); continue; }
    if (!/^\|/.test(key[2])) { out.error = unquote(key[2]); continue; }
    const body = [];
    for (let j = i + 1; j < lines.length && lines[j].startsWith(indent + '  ') && body.length < MAX_ERROR_LINES; j++) body.push(lines[j].slice(indent.length + 2));
    out.error = body.join('\n');
  }
  if (out.error.length > MAX_ERROR_CHARS) out.error = out.error.slice(0, MAX_ERROR_CHARS - 1) + '…';
  return out;
}

export function main(args = process.argv.slice(2)) {
  try {
    if (args.length !== 2) throw new Error('usage');
    const result = checkCiBaseline(JSON.parse(readFileSync(args[0], 'utf8')), readFileSync(args[1], 'utf8'));
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch {
    // No ecoar argumentos, rutas o contenido potencialmente sensible.
    console.error('CI baseline: se requieren un informe JSON válido y su TAP legible');
    return 1;
  }
}
const invokedAsScript = process.argv[1] && (() => {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (invokedAsScript) process.exitCode = main();
