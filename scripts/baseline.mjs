#!/usr/bin/env node
// ODD-01: baseline reproducible durable.
// Ejecuta la suite exactamente una vez con reporter TAP y cobertura usando
// spawn (sin shell), y emite un informe JSON estable en stdout. Sin dependencias
// externas: solo builtins de Node >= 24.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
// El modelo Win32 de destinos sustituye esta importación, no la del fichero de progreso.
import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { appendFileSync, closeSync, constants, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const SCHEMA = 'antena.baseline/1';
const MAX_STDERR = 4000;
const MAX_TAP = 5 * 1024 * 1024;
const MAX_LINK_HOPS = 40;

// --- Descubrimiento y comando ------------------------------------------------
export function resolveRepoRoot(metaUrl = import.meta.url) {
  return path.resolve(path.dirname(fileURLToPath(metaUrl)), '..');
}

/** Lista ordenada de test/*.test.mjs (sin helpers ni subdirectorios). */
export function discoverTestFiles(repoRoot) {
  const dir = path.join(repoRoot, 'test');
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.test.mjs'))
    .map(e => path.posix.join('test', e.name))
    .sort();
}

// #87: Node's default per-test timeout is Infinity, so one hung test used to block the whole run
// (and the CI job) until the suite watchdog. With a default, it fails with its own name; tests
// that set an explicit { timeout } keep their own budget. --test-force-exit is deliberately NOT
// used: it discards failures thrown after a test returns (a false green in CI). A leaked handle
// still keeps its file alive; runSuite's watchdog reports the file even if its tests finished.
export const DEFAULT_TEST_TIMEOUT_MS = 300_000;
export const TEST_GROUPS = Object.freeze(['unit', 'browser', 'platform']);
const BASELINE_REPORTER = `--test-reporter=${import.meta.url}`;

export function testCommand(files, { coverage = true, timeoutMs = DEFAULT_TEST_TIMEOUT_MS } = {}) {
  return ['--test', BASELINE_REPORTER, `--test-timeout=${timeoutMs}`, ...(coverage ? ['--experimental-test-coverage'] : []), ...files];
}

// --- Progreso de Node en un fichero por ejecución, aparte del TAP --------------
const PROGRESS_FILE = 'ANTENA_BASELINE_PROGRESS_FILE';
const PROGRESS_PARENT = 'ANTENA_BASELINE_PROGRESS_PARENT';
const relativeFile = (file, cwd) => path.relative(cwd, path.resolve(cwd, file)).split(path.sep).join('/');

async function* withProgress(source, progressFile) {
  const fd = openSync(progressFile, constants.O_WRONLY | constants.O_APPEND);
  try {
    for await (const event of source) {
      if (event.type === 'test:dequeue' || event.type === 'test:complete') {
        const { file, entryFile, name, testId, parentId, nesting, line, column } = event.data;
        if (entryFile || file) {
          // Node omite el Subtest del fichero si ya publicó sus tests. El wrapper
          // del proceso tiene como nombre la ruta y no tiene entryFile.
          const wrapper = !entryFile && nesting === 0 && path.relative(path.resolve(name), file) === '';
          const id = wrapper ? null : testId ?? JSON.stringify([file, line, column, nesting, name]);
          const progress = [relativeFile(entryFile ?? file, process.cwd()), id];
          if (event.type === 'test:dequeue') progress.push(name, nesting, parentId);
          appendFileSync(fd, JSON.stringify(progress) + '\n');
        }
      }
      yield event;
    }
  } finally { closeSync(fd); }
}

// # Subtest sale en orden de declaración, no de ejecución. El reporter TAP
// nativo recibe todos los eventos intactos; el progreso nunca ocupa sus bytes.
export default async function* baselineTap(source) {
  const { tap } = await import('node:test/reporters');
  const progressFile = process.env[PROGRESS_FILE];
  // Un runner anidado puede heredar el entorno, pero no es hijo del dueño del fichero.
  const ownProgress = progressFile && process.env[PROGRESS_PARENT] === String(process.ppid);
  yield* tap(ownProgress ? withProgress(source, progressFile) : source);
}

// --- Parser TAP --------------------------------------------------------------
const TEST_RE = /^(ok|not ok) (\d+) - (.*)$/;
const DIRECTIVE_RE = /#\s*(SKIP|TODO)\b\s*(.*)$/i;
const SUMMARY_RE = /^#\s*(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+([\d.]+)\s*$/;
const PLAN_RE = /^1\.\.(\d+)\s*$/;
const SUMMARY_KEYS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

function toNum(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// El agregado de Node sigue siendo crudo; solo se filtran las entradas individuales.
function excludedCoverageFile(file) {
  const normalized = file.replaceAll('\\', '/').replace(/^\.\//, '');
  const comparable = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  const tmp = tmpdir().replaceAll('\\', '/').replace(/\/$/, '');
  const root = resolveRepoRoot().replaceAll('\\', '/');
  const inDir = dir => {
    const prefix = process.platform === 'win32' ? dir.toLowerCase() : dir;
    return comparable === prefix || comparable.startsWith(prefix + '/');
  };
  return inDir('test') || inDir(root + '/test') || inDir(tmp) ||
    /^\/?(?:var\/tmp|tmp)(?:\/|$)/.test(comparable) ||
    /(?:^|\/)(?:antena-stub-|odd09-config-)[^/]*\//.test(comparable);
}

/** Extrae agregado y ficheros del bloque de cobertura (formato Node 22 y 24). */
export function parseCoverage(lines) {
  const start = lines.findIndex(l => /^#\s*start of coverage report/.test(l));
  if (start === -1) return null;
  const files = [], folders = [];
  let aggregate = null;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#\s*end of coverage report/.test(lines[i])) break;
    // El espacio tras # es del reporter TAP; los siguientes indican profundidad.
    const row = /^# (.*?)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|/.exec(lines[i]);
    if (!row) continue;
    const name = row[1].trim();
    const depth = row[1].length - row[1].trimStart().length;
    const metrics = { lines: toNum(row[2]), branches: toNum(row[3]), functions: toNum(row[4]) };
    if (/^all files$/i.test(name)) { aggregate = { file: 'all files', ...metrics }; continue; }
    if (!name || name === 'file') continue;
    while (folders.length && folders.at(-1).depth >= depth) folders.pop();
    if (metrics.lines === null && metrics.branches === null && metrics.functions === null) {
      folders.push({ depth, name });
      continue;
    }
    const file = [ ...folders.map(folder => folder.name), name ].join('/');
    if (!excludedCoverageFile(file)) files.push({ file, ...metrics });
  }
  return files.length || aggregate ? { available: true, aggregate, files } : null;
}

/** Parsea TAP de node:test. Cuenta desde el resumen completo (autoritativo para
 *  suites anidadas); si falta, deriva de directivas y marca el reporte incompleto. */
export function parseTap(raw) {
  const lines = String(raw ?? '').split(/\r?\n/);
  const tests = [];
  const summary = {};
  let plan = null;
  for (const line of lines) {
    const m = TEST_RE.exec(line);
    if (m) {
      let name = m[3];
      let directive = null;
      let reason = '';
      const d = DIRECTIVE_RE.exec(name);
      if (d) { directive = d[1].toUpperCase(); reason = d[2].trim(); name = name.slice(0, d.index).trim(); }
      tests.push({ number: Number(m[2]), ok: m[1] === 'ok', name, directive, reason });
      continue;
    }
    const s = SUMMARY_RE.exec(line);
    if (s) { summary[s[1]] = Number(s[2]); continue; }
    const p = PLAN_RE.exec(line);
    if (p) plan = Number(p[1]);
  }
  const directiveCounts = { total: tests.length, pass: 0, fail: 0, skipped: 0, todo: 0, cancelled: 0 };
  for (const t of tests) {
    if (t.directive === 'SKIP') directiveCounts.skipped++;
    else if (t.directive === 'TODO') directiveCounts.todo++;
    else if (t.ok) directiveCounts.pass++;
    else directiveCounts.fail++;
  }
  const missing = SUMMARY_KEYS.filter(k => !Number.isInteger(summary[k]));
  const hasSummary = missing.length === 0;
  const sum = hasSummary ? summary.pass + summary.fail + summary.cancelled + summary.skipped + summary.todo : null;
  const protocolErrors = [];
  if (plan === null) protocolErrors.push('falta el plan raíz 1..N');
  if (!hasSummary) protocolErrors.push(`falta el resumen de node:test (${missing.join(', ')})`);
  else if (summary.tests !== sum) protocolErrors.push(`resumen inconsistente: # tests ${summary.tests} ≠ pass+fail+cancelled+skipped+todo (${sum})`);
  const counts = hasSummary
    ? { total: summary.tests, pass: summary.pass, fail: summary.fail, skipped: summary.skipped, todo: summary.todo, cancelled: summary.cancelled }
    : directiveCounts;
  return { tests, summary, counts, directiveCounts, plan, complete: protocolErrors.length === 0, protocolErrors, coverage: parseCoverage(lines) };
}

// Solo deshace los escapes que TAP añade a los comentarios/nombres.
const unescapeTap = text => text.replace(/\\([\\#])/g, '$1');

function trackProgress() {
  const live = new Map();
  let observed = false;
  return {
    update(progress) {
      if (!Array.isArray(progress) || typeof progress[0] !== 'string') return;
      const [file, id, name, nesting, parentId] = progress;
      if (id !== null && typeof id !== 'number' && typeof id !== 'string') return;
      const start = progress.length === 5 && typeof name === 'string' && Number.isInteger(nesting);
      if (!start && progress.length !== 2) return;
      observed = true;
      if (id === null) {
        if (start) live.set(file, new Map());
        else live.delete(file);
      } else {
        const tests = live.get(file);
        if (!tests) return;
        if (start) {
          const parent = parentId ?? [...tests].findLast(([, test]) => test.nesting === nesting - 1)?.[0];
          tests.set(id, { name, nesting, parent });
        } else tests.delete(id);
      }
    },
    snapshot() {
      if (!observed) return null;
      return [...live.keys()].sort().map(file => {
        const tests = live.get(file);
        const parents = new Set([...tests.values()].map(test => test.parent));
        return { file, tests: [...tests].filter(([id]) => !parents.has(id)).map(([, test]) => test.name) };
      });
    },
  };
}

function readProgress(progressFile) {
  const lines = readFileSync(progressFile, 'utf8').split('\n');
  lines.pop(); // Si el corte interrumpió una escritura, solo se omite el registro final parcial.
  const progress = trackProgress();
  for (const line of lines) progress.update(JSON.parse(line));
  return progress.snapshot();
}

// Compatibilidad con runners inyectados que solo publican TAP con wrappers de fichero.
function tapSubtests(lines, cwd) {
  const live = new Map();
  let current = null;
  for (const line of lines) {
    const body = line.trimStart();
    const depth = line.length - body.length;
    const start = body.startsWith('# Subtest: ');
    const result = start ? null : TEST_RE.exec(body);
    if (!start && !result) continue;
    const name = unescapeTap(start ? body.slice('# Subtest: '.length) : result[3].replace(/\s+#\s*(SKIP|TODO|EXPECTED FAILURE)\b.*$/i, ''));
    if (depth === 0 && name.endsWith('.test.mjs')) {
      const file = relativeFile(name, cwd);
      if (start) {
        current = file;
        live.set(file, []);
      } else {
        live.delete(file);
        if (current === file) current = null;
      }
    } else if (depth > 0 && current !== null) {
      const stack = live.get(current);
      if (start) {
        while (stack.at(-1)?.depth >= depth) stack.pop();
        stack.push({ name, depth });
      } else {
        const finished = stack.findLastIndex(test => test.depth === depth && test.name === name);
        if (finished !== -1) stack.length = finished;
      }
    }
  }
  return [...live.keys()].sort().map(file => ({ file, tests: live.get(file).slice(-1).map(test => test.name) }));
}

function readInFlight(tap, cwd) {
  const lines = tap.split(/\r?\n/);
  lines.pop(); // La última línea puede haber quedado a medias al cortar el runner.
  return tapSubtests(lines, cwd instanceof URL ? fileURLToPath(cwd) : (cwd ?? process.cwd()));
}

// --- Runner inyectable -------------------------------------------------------
// Limpia el contexto de node:test del proceso padre: un `node --test` anidado
// hereda NODE_TEST_CONTEXT y saldría 0 sin ejecutar nada (false GREEN).
function childEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  return env;
}

const windows = process.platform === 'win32';
const exited = child => child.exitCode !== null || child.signalCode !== null;

async function terminateTree(child, signal = 'SIGKILL') {
  const { pid } = child;
  if (!pid) return null; // No llegó a arrancar; no hay PID/grupo propio.
  try {
    if (windows) {
      if (exited(child)) return 'el proceso raíz ya salió antes de ejecutar taskkill';
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
      const [code, killedBy] = await once(killer, 'close');
      if (code !== 0) throw new Error(`taskkill salió con ${code ?? killedBy}`);
    } else {
      // detached asigna un grupo propio; sigue siendo válido si solo salió el líder.
      process.kill(-pid, signal);
    }
    return null;
  } catch (error) {
    if (!windows && error.code === 'ESRCH') return null;
    // Si falló el mecanismo de árbol, aún intentamos parar al hijo que poseemos.
    if (!exited(child)) {
      try { child.kill(signal); } catch { /* Se conserva el error de árbol. */ }
    }
    return error.message;
  }
}

export function runSuite({ cwd = process.cwd(), execPath = process.execPath, args = [], timeoutMs = 20 * 60_000 } = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const decoder = new StringDecoder('utf8');
    let stdout = '';
    let stderr = '';
    let tapBytes = 0;
    let error = null;
    let interrupted = null;
    let parentSignal;
    let terminating;
    let timer;
    const reporter = args.includes(BASELINE_REPORTER) ? BASELINE_REPORTER : null;
    let progressDir;
    let progressFile;
    const cleanupProgress = () => {
      if (!progressDir) return;
      try { rmSync(progressDir, { recursive: true, force: true }); }
      catch (err) { error ??= err.message; }
    };
    const finish = (code, signal, terminationError = null, progress = null) => resolve({
      execPath, timeoutMs, durationMs: Date.now() - started,
      stdout: interrupted ? stdout : stdout + decoder.end(), stderr,
      timedOut: interrupted === 'timeout', overflow: interrupted === 'overflow',
      exitCode: error ? null : code, signal: error ? null : signal, error,
      ...(reporter && { reporter }),
      ...(interrupted && { inFlight: progress ?? readInFlight(stdout, cwd), terminationError }),
    });
    let child;
    try {
      const env = childEnv();
      if (reporter) {
        progressDir = mkdtempSync(path.resolve(tmpdir(), 'antena-baseline-progress-'));
        progressFile = path.join(progressDir, 'progress.jsonl');
        writeFileSync(progressFile, '', { flag: 'wx', mode: 0o600 });
        env[PROGRESS_FILE] = progressFile;
        env[PROGRESS_PARENT] = String(process.pid);
      }
      child = spawn(execPath, args, { cwd, detached: !windows, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    } catch (err) {
      error = err.message;
      cleanupProgress();
      finish(null, null);
      return;
    }
    const stopTree = () => {
      clearTimeout(timer);
      terminating ??= terminateTree(child).then(failure => {
        // No esperar stdout/stderr heredados por procesos que escaparon al grupo.
        child.stdout.destroy();
        child.stderr.destroy();
        return failure;
      });
    };
    const interrupt = reason => {
      if (interrupted) return;
      interrupted = reason;
      stopTree();
    };
    const ownsGroup = !windows && child.pid;
    const onParentExit = () => {
      if (ownsGroup) void terminateTree(child); // El kill POSIX es síncrono.
      cleanupProgress();
    };
    const forwardSignal = signal => {
      parentSignal ??= signal;
      void terminateTree(child, signal);
      if (exited(child)) stopTree();
    };
    if (ownsGroup) {
      process.on('SIGINT', forwardSignal);
      process.on('SIGTERM', forwardSignal);
      child.once('exit', () => { if (parentSignal) stopTree(); });
    }
    if (ownsGroup || progressDir) process.on('exit', onParentExit);
    child.stdout.on('data', chunk => {
      if (interrupted) return;
      stdout += decoder.write(chunk.subarray(0, MAX_TAP - tapBytes));
      tapBytes += chunk.length;
      if (tapBytes > MAX_TAP) interrupt('overflow');
    });
    child.stderr.on('data', chunk => { if (stderr.length < MAX_STDERR) stderr += chunk; });
    child.on('error', err => { if (!interrupted) error = err.message; });
    child.once('close', async (code, signal) => {
      clearTimeout(timer);
      const failure = await terminating;
      let progress = null;
      if (progressFile) {
        try { progress = readProgress(progressFile); }
        catch (err) { error ??= err.message; }
        finally { cleanupProgress(); }
      }
      if (ownsGroup || progressDir) process.off('exit', onParentExit);
      if (ownsGroup) {
        process.off('SIGINT', forwardSignal);
        process.off('SIGTERM', forwardSignal);
        // Solo cuando ya cerró el último runner y nadie más gestiona la señal.
        if (parentSignal && !process.listenerCount(parentSignal)) process.kill(process.pid, parentSignal);
      }
      finish(code, signal, failure, progress);
    });
    timer = setTimeout(() => interrupt('timeout'), timeoutMs);
  });
}

// --- Informe -----------------------------------------------------------------
export function readCommit(cwd) {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  return String(r.stdout || '').trim() || null;
}

function interruptionWarning(run) {
  if (!run.timedOut && !run.overflow) return null;
  const reason = run.timedOut
    ? `runner excedió ${run.timeoutMs} ms y se terminó`
    : `la salida TAP superó ${MAX_TAP} bytes; se truncó y se terminó el runner`;
  const live = (run.inFlight ?? []).map(({ file, tests }) => tests.length ? `${file} (${tests.join(', ')})` : file);
  const progress = live.length ? `en curso: ${live.join(', ')}` : 'sin progreso en curso registrado';
  const failure = run.terminationError ? `; no se pudo terminar todo el árbol: ${run.terminationError}` : '';
  return `${reason}; ${progress}${failure}`.replace(/[\x00-\x1f\x7f-\x9f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

export function buildReport({ repoRoot, testFiles, command, run, parsed, coverageRequested, gitCommit }) {
  const warnings = [];
  const interruption = interruptionWarning(run);
  if (run.error) warnings.push(`runner no pudo arrancar: ${run.error}`);
  if (interruption) warnings.push(interruption);
  if (!parsed.complete) warnings.push(`protocolo TAP incompleto: ${parsed.protocolErrors.join('; ')}; no se declara GREEN`);
  if (parsed.complete && parsed.counts.total === 0) warnings.push('la suite no ejecutó ningún test; no se declara GREEN');
  let coverage;
  if (!coverageRequested) {
    coverage = { available: false, reason: 'desactivada con --no-coverage' };
  } else if (parsed.coverage) {
    coverage = parsed.coverage;
  } else {
    coverage = { available: false, reason: 'el runner no emitió cobertura (Node sin --experimental-test-coverage o formato no reconocido)' };
    warnings.push('cobertura solicitada pero ausente; no se inventan porcentajes');
  }
  const skips = parsed.tests.filter(t => t.directive === 'SKIP').map(t => ({ name: t.name, reason: t.reason }));
  if (coverage.available) {
    const browser = coverage.files.filter(f => /^public[\\/]/.test(f.file));
    if (browser.length) warnings.push(`cobertura de navegador presente (no publicada): ${browser.map(f => f.file).join(', ')}`);
    const testsCovered = coverage.files.filter(f => /^(test|helpers)[\\/]/.test(f.file));
    if (testsCovered.length) warnings.push(`la cobertura de este Node incluye ${testsCovered.length} ficheros de test; el agregado es crudo y no comparable entre versiones de Node`);
  }
  const notes = [];
  const chromeSkips = skips.filter(s => /chrome|navegador|browser/i.test(`${s.name} ${s.reason}`));
  if (chromeSkips.length) notes.push({ kind: 'portability-unverified', defer: 'ODD-24', tests: chromeSkips.map(s => s.name) });
  const ok = run.exitCode === 0 && !run.error && !run.timedOut && !run.overflow && parsed.complete && parsed.counts.total > 0 && parsed.counts.fail === 0 && parsed.counts.cancelled === 0;
  return {
    schema: SCHEMA,
    ok,
    generatedAt: new Date().toISOString(),
    environment: { node: process.version, platform: process.platform, arch: process.arch, cwd: repoRoot, commit: gitCommit ?? null },
    command,
    runner: {
      execPath: run.execPath,
      exitCode: run.exitCode,
      signal: run.signal,
      durationMs: run.durationMs,
      timedOut: run.timedOut,
      ...(run.reporter && { reporter: run.reporter }),
      ...(interruption && { inFlight: run.inFlight ?? [] }),
      stderr: String(run.stderr || '').slice(0, MAX_STDERR),
    },
    tests: { files: testFiles, counts: parsed.counts, durationMs: parsed.summary.duration_ms ?? null, skips },
    coverage,
    warnings,
    notes,
  };
}

// --- CLI ---------------------------------------------------------------------
// No ecoa valores tras '=' ni bytes fuera de ASCII imprimible: el mensaje de
// error no vuelca argumentos crudos (posibles rutas o secretos).
function safeArg(arg) {
  return String(arg).split('=')[0].replace(/[^\x20-\x7e]/g, '?').slice(0, 40);
}

export function parseArgs(argv) {
  const opts = { output: null, tap: null, group: null, coverage: true, help: false, errors: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-coverage') opts.coverage = false;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--group' || a.startsWith('--group=')) {
      const value = a === '--group' ? argv[++i] : a.slice('--group='.length);
      if (value === undefined || value.startsWith('--')) {
        opts.errors.push('--group requiere unit, browser o platform');
        if (value !== undefined) i--;
      } else if (!TEST_GROUPS.includes(value)) opts.errors.push('--group requiere unit, browser o platform');
      else opts.group = value;
    } else if (a === '--output' || a === '--tap') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) { opts.errors.push(`${a} requiere una ruta`); i--; }
      else if (value === '') opts.errors.push(`${a} requiere una ruta`);
      else opts[a.slice(2)] = value;
    } else if (a.startsWith('--output=')) {
      const value = a.slice('--output='.length);
      if (value) opts.output = value; else opts.errors.push('--output= requiere una ruta');
    } else if (a.startsWith('--tap=')) {
      const value = a.slice('--tap='.length);
      if (value) opts.tap = value; else opts.errors.push('--tap= requiere una ruta');
    } else {
      opts.errors.push(a.startsWith('-') ? `argumento no reconocido: ${safeArg(a)}` : 'argumento posicional no soportado (se esperaban solo flags)');
    }
  }
  return opts;
}

const HELP = `Uso: pnpm baseline [opciones]

Ejecuta la suite una vez (sin shell) con TAP nativo y cobertura, y escribe un
informe JSON en stdout. Códigos de salida estables: 0 = suite completa sin fail,
cancel ni error de protocolo; 1 = fail, cancel, protocolo TAP incompleto, error
de runner/timeout/desbordamiento o flags inválidos. Si se alcanza el límite de
tiempo o de TAP, se corta el grupo/árbol del runner y se informa el progreso
en curso, registrado en un fichero temporal separado del TAP. El informe
conserva el comando equivalente con TAP en command y registra el argumento
real del reporter en runner.reporter.

  --group <grupo>   Ejecuta solo unit, browser o platform (por defecto: toda la suite).
  --output <ruta>   Guarda además el informe JSON en <ruta> (string).
  --tap <ruta>      Guarda la salida TAP cruda en <ruta> (string).
  --no-coverage     No pide cobertura al runner (booleano).
  -h, --help        Muestra esta ayuda.`;

function humanSummary(report) {
  const c = report.tests.counts;
  const cov = report.coverage.available ? ` · cobertura ${report.coverage.aggregate?.lines ?? '?'} % líneas` : ' · cobertura no disponible';
  return `baseline ${report.ok ? 'OK' : 'FALLO'}: ${c.pass} pass, ${c.fail} fail, ${c.skipped} skipped, ${c.cancelled} cancelled${cov}`;
}

/** Identidad física de dos destinos ya existentes (symlink o hardlink al mismo inodo). */
function sameExistingFile(a, b) {
  try {
    const fa = statSync(a, { bigint: true });
    const fb = statSync(b, { bigint: true });
    return fa.dev === fb.dev && fa.ino === fb.ino;
  } catch {
    return false;
  }
}

// La IO Win32 ordinaria colapsa dots antes de atravesar symlinks; Unix no.
// Excluir namespaces/device, incluso con separadores alternativos: no medidos.
function normalizeOrdinaryWin32Path(target, parent = '') {
  const namespace = /^[\\/]{2}[?.][\\/]/;
  if (process.platform !== 'win32' || namespace.test(target) || namespace.test(parent)) return target;
  const expanded = parent && !path.isAbsolute(target) ? `${parent}${path.sep}${target}` : target;
  return path.normalize(expanded);
}

/** Resuelve con semántica nativa: Unix expande symlinks ANTES de '..'; Win32
 *  ordinario normaliza antes de recorrer, también el readlink relativo al padre.
 *  En Unix, resolve/join del readlink cambiaría su significado. Permite colas
 *  aún ausentes, sin inventar padres para 'ausente/..' en el recorrido físico.
 *  Errores y enlaces cíclicos/no resolubles devuelven null; la E/S fallará después. */
function canonicalDestination(target) {
  const separator = process.platform === 'win32' ? /[\\/]/ : /\//;
  let absolute = target;
  if (!path.isAbsolute(absolute)) {
    // En Windows, C:ruta es relativa al cwd de esa unidad, no al cwd general.
    const drive = process.platform === 'win32' && /^[A-Za-z]:/.test(absolute);
    const parent = drive ? path.resolve(absolute.slice(0, 2)) : process.cwd();
    absolute = `${parent}${path.sep}${drive ? absolute.slice(2) : absolute}`;
  }
  absolute = normalizeOrdinaryWin32Path(absolute);
  let current = path.parse(absolute).root;
  let pending = absolute.slice(current.length).split(separator);
  let hops = 0;
  while (pending.length) {
    const part = pending.shift();
    if (!part || part === '.') continue;
    if (part === '..') { current = path.dirname(current); continue; }
    const next = path.join(current, part);
    let entry;
    try { entry = lstatSync(next); }
    catch (err) {
      if (err.code !== 'ENOENT' || pending.includes('..')) return null;
      return path.join(next, ...pending);
    }
    if (entry.isSymbolicLink()) {
      if (++hops > MAX_LINK_HOPS) return null;
      let link;
      try { link = readlinkSync(next); } catch { return null; }
      link = normalizeOrdinaryWin32Path(link, current);
      if (path.isAbsolute(link)) {
        current = path.parse(link).root;
        link = link.slice(current.length);
      }
      pending = [...link.split(separator), ...pending];
    } else {
      if (pending.length && !entry.isDirectory()) return null;
      // `next` contiene solo componentes ya recorridos: realpath recupera el
      // nombre canónico sin colapsar el '..' físico aún pendiente en Unix.
      try { current = realpathSync(next); } catch { return null; }
    }
  }
  return current;
}

/** Compara colas idénticas bajo ancestros físicamente iguales aunque realpath
 *  conserve grafías distintas. Solo recibe rutas ya recorridas por el resolver;
 *  no cambia mayúsculas de componentes ausentes ni reinterpreta enlaces/'..'. */
function sameMissingDestination(a, b) {
  while (path.basename(a) === path.basename(b)) {
    const parentA = path.dirname(a), parentB = path.dirname(b);
    if (parentA === a || parentB === b) return false;
    if (sameExistingFile(parentA, parentB)) return true;
    a = parentA;
    b = parentB;
  }
  return false;
}

/** Colisión física de ficheros existentes (incluidos hardlinks) o de destinos
 *  nuevos bajo padres aliaseados. La igualdad léxica con '..' no es evidencia. */
export function destinationCollision(tap, output) {
  if (!tap || !output) return false;
  if (sameExistingFile(tap, output)) return true;
  const canonTap = canonicalDestination(tap);
  const canonOutput = canonicalDestination(output);
  if (canonTap !== null && canonOutput !== null) {
    return canonTap === canonOutput || sameMissingDestination(canonTap, canonOutput);
  }
  // Mantener el rechazo conservador de rutas léxicamente iguales pero inválidas
  // (p. ej. padre-ausente/../out); nunca sustituye una resolución física válida.
  return path.resolve(tap) === path.resolve(output);
}

export async function main(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr, repoRoot = resolveRepoRoot(), execPath = process.execPath, runner = runSuite } = {}) {
  const opts = parseArgs(argv);
  if (opts.errors.length) { stderr.write(`baseline: ${opts.errors.join('; ')}\n`); return 1; }
  if (destinationCollision(opts.tap, opts.output)) { stderr.write('baseline: --tap y --output no pueden apuntar al mismo destino\n'); return 1; }
  if (opts.help) { stdout.write(HELP + '\n'); return 0; }
  let testFiles;
  if (opts.group) {
    try {
      const { groupFiles } = await import('./test-groups.mjs');
      testFiles = groupFiles(repoRoot, opts.group);
    } catch (error) {
      stderr.write(`baseline: ${error.message}\n`);
      return 1;
    }
  } else testFiles = discoverTestFiles(repoRoot);
  if (!testFiles.length) {
    stderr.write('baseline: no se encontraron test/*.test.mjs\n');
    return 1;
  }
  const args = testCommand(testFiles, { coverage: opts.coverage });
  const command = [execPath, ...args.map(arg => arg === BASELINE_REPORTER ? '--test-reporter=tap' : arg)];
  const run = await runner({ cwd: repoRoot, execPath, args });
  const parsed = parseTap(run.stdout);
  const report = buildReport({ repoRoot, testFiles, command, run, parsed, coverageRequested: opts.coverage, gitCommit: readCommit(repoRoot) });
  if (opts.group) report.tests.group = opts.group;
  const json = JSON.stringify(report, null, 2);
  if (opts.tap) writeFileSync(opts.tap, run.stdout);
  if (opts.output) writeFileSync(opts.output, json + '\n');
  stdout.write(json + '\n');
  stderr.write(humanSummary(report) + '\n');
  const interruption = interruptionWarning(run);
  if (interruption) stderr.write(interruption + '\n');
  return report.ok ? 0 : 1;
}

const isMain = process.argv[1] && (() => {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isMain) {
  main()
    .then(code => { process.exitCode = code; })
    .catch(err => { process.stderr.write(`baseline: error inesperado: ${err?.stack || err}\n`); process.exitCode = 1; });
}
