import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, watch } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_TEST_TIMEOUT_MS, main, runSuite } from '../scripts/baseline.mjs';
import { checkCiBaseline, REQUIRED_BROWSER_TESTS } from '../scripts/ci-baseline.mjs';

const DONE = 'test/a.test.mjs';
const HUNG = 'test/b.test.mjs';
const TAP = [
  'TAP version 13',
  `# Subtest: ${DONE}`,
  '    # Subtest: primera',
  '    not ok 1 - primera # TODO conocida',
  '    1..1',
  `ok 1 - ${DONE}`,
  `# Subtest: ${HUNG}`,
  '    # Subtest: grupo',
  '        # Subtest: terminada',
  '        ok 1 - terminada # SKIP no aplica',
  '        # Subtest: conexión colgada',
  '',
].join('\r\n');

async function fixture(t) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'antena-baseline-watchdog-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(path.join(cwd, 'test'));
  return cwd;
}

function isRunning(pid) {
  try { process.kill(pid, 0); }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  if (process.platform === 'win32') return true;
  // SIGKILL stops the grandchild, but only its new parent can reap its zombie.
  const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  assert.ifError(ps.error);
  if (ps.status === 1 && !ps.stdout.trim()) return false; // reaped between kill(0) and ps
  assert.equal(ps.status, 0, ps.stderr);
  return !ps.stdout.trimStart().startsWith('Z');
}

async function runningAfterSignals(pids) {
  const deadline = Date.now() + 750;
  let running = pids.filter(isRunning);
  while (running.length && Date.now() < deadline) {
    await sleep(30);
    running = running.filter(isRunning);
  }
  return running;
}

function cleanUpFixtures(pids) {
  // A RED run still owns these processes; do not leave a live fixture behind.
  for (const pid of pids.slice().reverse()) {
    if (isRunning(pid)) {
      try { process.kill(pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
}

async function readPids(receipt) {
  try { return JSON.parse(await readFile(receipt, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function baseline(cwd, runner, args = []) {
  const out = [], err = [];
  const code = await main(['--no-coverage', ...args], {
    repoRoot: cwd, runner,
    stdout: { write: text => out.push(text) }, stderr: { write: text => err.push(text) },
  });
  return { code, report: JSON.parse(out.join('')), stderr: err.join('') };
}

for (const overflow of [false, true]) {
  const reason = overflow ? 'desbordamiento TAP' : 'límite de tiempo';
  test(`baseline: ${reason} identifica el test vivo y termina el árbol`, async t => {
    const cwd = await fixture(t);
    for (const file of [DONE, HUNG]) await writeFile(path.join(cwd, file), '');
    const fake = path.join(cwd, 'runner.mjs');
    const receipt = path.join(cwd, 'pids.json');
    await writeFile(fake, `
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const held = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
      held.once('spawn', () => {
        writeFileSync(${JSON.stringify(receipt)}, JSON.stringify([process.pid, held.pid]));
        process.stdout.write(${JSON.stringify(TAP)});
        if (${overflow}) process.stdout.write('x'.repeat(5 * 1024 * 1024));
      });
    `);
    const timeoutMs = overflow ? 4000 : 1500;
    let result, processesAlive;
    try {
      result = await baseline(cwd, options => runSuite({ ...options, args: [fake], timeoutMs }));
    } finally {
      const pids = await readPids(receipt);
      assert.equal(pids.length, 2, 'el runner y el nieto deben arrancar en el fixture');
      assert.ok(pids.every(pid => Number.isSafeInteger(pid) && pid > 0) && pids[0] !== pids[1]);
      try {
        const running = await runningAfterSignals(pids);
        processesAlive = pids.map(pid => running.includes(pid));
      } finally { cleanUpFixtures(pids); }
    }
    const warning = (overflow
      ? 'la salida TAP superó 5242880 bytes; se truncó y se terminó el runner'
      : `runner excedió ${timeoutMs} ms y se terminó`) + `; en curso: ${HUNG} (conexión colgada)`;
    const { code, report, stderr } = result;
    assert.deepEqual({
      code, ok: report.ok, timedOut: report.runner.timedOut, inFlight: report.runner.inFlight,
      counts: report.tests.counts, warnings: report.warnings, stderr, processesAlive,
    }, {
      code: 1, ok: false, timedOut: !overflow, inFlight: [{ file: HUNG, tests: ['conexión colgada'] }],
      counts: { total: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 },
      warnings: [warning, 'protocolo TAP incompleto: falta el plan raíz 1..N; falta el resumen de node:test (tests, pass, fail, cancelled, skipped, todo); no se declara GREEN'],
      stderr: `baseline FALLO: 1 pass, 0 fail, 0 skipped, 0 cancelled · cobertura no disponible\n${warning}\n`,
      processesAlive: [false, false],
    });
  });
}

test('baseline: el TAP real identifica la hoja activa y el archivo que solo retiene un handle', async t => {
  const cwd = await fixture(t);
  const leaked = 'test/c.test.mjs';
  const receipts = [path.join(cwd, 'hung.json'), path.join(cwd, 'leaked.json')];
  const recordPid = index => `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(receipts[index])}, JSON.stringify([process.pid]));
  `;
  await writeFile(path.join(cwd, DONE), `
    import { test } from 'node:test';
    ${recordPid(0)}
    test('grupo', { concurrency: true }, async t => {
      await Promise.all([
        t.test('primera terminada', () => {}),
        t.test('hoja colgada', () => new Promise(resolve => setTimeout(resolve, 60000))),
      ]);
    });
  `);
  await writeFile(path.join(cwd, HUNG), `import { test } from 'node:test';\ntest('otro archivo termina', () => {});\n`);
  await writeFile(path.join(cwd, leaked), `
    import { test } from 'node:test';
    ${recordPid(1)}
    test('cuerpo terminado', () => { setInterval(() => {}, 60000); });
  `);
  const timeoutMs = 2500;
  let result;
  try {
    result = await baseline(cwd, ({ args, ...options }) =>
      runSuite({ ...options, args: ['--test-concurrency=2', ...args], timeoutMs }));
  } finally {
    for (const receipt of receipts) cleanUpFixtures(await readPids(receipt));
  }
  const { code, report, stderr } = result;
  const warning = `runner excedió ${timeoutMs} ms y se terminó; en curso: ${DONE} (hoja colgada), ${leaked}`;
  assert.deepEqual({ code, ok: report.ok, timedOut: report.runner.timedOut, inFlight: report.runner.inFlight, warning: report.warnings[0], stderr }, {
    code: 1, ok: false, timedOut: true,
    inFlight: [{ file: DONE, tests: ['hoja colgada'] }, { file: leaked, tests: [] }],
    warning,
    stderr: `baseline FALLO: 0 pass, 0 fail, 0 skipped, 0 cancelled · cobertura no disponible\n${warning}\n`,
  });
});

const TAP_LIMIT = 5 * 1024 * 1024;
// latin1 es reversible byte por byte; no se normaliza nada salvo los tiempos de Node.
const withoutDurations = tap => tap.toString('latin1').replace(/^((?: +duration_ms: |# duration_ms ))[\d.]+(?=\r?$)/gm, '$1<ms>');

for (const traceBytes of [0, TAP_LIMIT - 4000]) {
  test(`baseline publica TAP nativo y pasa el gate de CI con ${traceBytes} bytes de traza`, async t => {
    const cwd = await fixture(t);
    const artifact = path.join(cwd, 'baseline.tap');
    const labels = [...REQUIRED_BROWSER_TESTS, ...Array.from({ length: 24 }, (_, i) => `check ${i + 1}`)];
    await writeFile(path.join(cwd, DONE), `
      import { test } from 'node:test';
      for (const label of ${JSON.stringify(labels)}) test(label, () => {});
      test('trace', t => t.diagnostic('trace ' + 'x'.repeat(${traceBytes})));
    `);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;
    const native = spawnSync(process.execPath, ['--test', '--test-concurrency=2', '--test-reporter=tap',
      `--test-timeout=${DEFAULT_TEST_TIMEOUT_MS}`, DONE], { cwd, env, maxBuffer: TAP_LIMIT + 4096, timeout: 10_000 });
    assert.ifError(native.error);
    assert.deepEqual([native.status, native.signal, native.stderr.toString()], [0, null, '']);
    assert.ok(native.stdout.length <= TAP_LIMIT, `el TAP nativo debe caber: ${native.stdout.length} bytes`);

    const result = await baseline(cwd, undefined, ['--tap', artifact]);
    const tap = await readFile(artifact);
    assert.deepEqual(checkCiBaseline(result.report, tap.toString('utf8')).errors, []);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, `baseline OK: ${labels.length + 1} pass, 0 fail, 0 skipped, 0 cancelled · cobertura no disponible\n`);
    assert.equal('inFlight' in result.report.runner, false);
    assert.ok(withoutDurations(tap) === withoutDurations(native.stdout),
      `TAP publicado (${tap.length} bytes) distinto del nativo (${native.stdout.length} bytes)`);
  });
}

test('baseline: el desbordamiento de TAP real solo identifica la hoja activa', async t => {
  const cwd = await fixture(t);
  const receipt = path.join(cwd, 'ready.json');
  const artifact = path.join(cwd, 'baseline.tap');
  await writeFile(path.join(cwd, DONE), `
    import { test } from 'node:test';
    import { existsSync, watch } from 'node:fs';
    await new Promise(resolve => {
      const ready = () => {
        if (existsSync('ready.json')) { watcher.close(); resolve(); }
      };
      const watcher = watch('.', ready);
      ready();
    });
    test('finished trace', t => t.diagnostic('x'.repeat(${TAP_LIMIT + 4096})));
  `);
  await writeFile(path.join(cwd, HUNG), `
    import { test } from 'node:test';
    import { renameSync, writeFileSync } from 'node:fs';
    test('outer', async t => {
      await t.test('finished leaf', () => {});
      await t.test('live leaf', () => {
        writeFileSync('ready.tmp', JSON.stringify([process.ppid, process.pid]));
        renameSync('ready.tmp', 'ready.json');
        return new Promise(resolve => setTimeout(resolve, 60000));
      });
    });
  `);
  let result, running;
  try {
    result = await baseline(cwd, ({ args, ...options }) =>
      runSuite({ ...options, args: ['--test-concurrency=2', ...args], timeoutMs: 4000 }), ['--tap', artifact]);
    const pids = await readPids(receipt);
    assert.equal(pids.length, 2, 'el runner y la hoja deben arrancar antes del trace');
    running = await runningAfterSignals(pids);
  } finally { cleanUpFixtures(await readPids(receipt)); }
  const { code, report, stderr } = result;
  const warning = `la salida TAP superó ${TAP_LIMIT} bytes; se truncó y se terminó el runner; en curso: ${HUNG} (live leaf)`;
  assert.deepEqual({
    code, ok: report.ok, timedOut: report.runner.timedOut, inFlight: report.runner.inFlight,
    warning: report.warnings[0], stderrSuffix: stderr.slice(stderr.indexOf('\n') + 1), running,
    tapBytes: (await stat(artifact)).size,
  }, {
    code: 1, ok: false, timedOut: false, inFlight: [{ file: HUNG, tests: ['live leaf'] }],
    warning, stderrSuffix: `${warning}\n`, running: [], tapBytes: TAP_LIMIT,
  });
});

// El resto de los watchdogs ejercitan el árbol nativo de Windows sin un skip en su TAP de CI.
if (process.platform !== 'win32') test('baseline: Ctrl-C y SIGTERM en primer plano, y salir del padre, no abandonan el grupo', { timeout: 10_000 }, async t => {
  const outcomes = [];
  const cases = [['SIGINT', [null, 'SIGINT']], ['SIGTERM', [null, 'SIGTERM']], ['SIGUSR2', [23, null]]];
  for (const [signal] of cases) {
    const cwd = await fixture(t);
    const receipt = path.join(cwd, 'ready.json');
    const driverPath = path.join(cwd, 'driver.mjs');
    await writeFile(path.join(cwd, HUNG), `
      import { test } from 'node:test';
      import { renameSync, writeFileSync } from 'node:fs';
      test('worker ready', () => {
        writeFileSync('ready.tmp', JSON.stringify([process.ppid, process.pid]));
        renameSync('ready.tmp', 'ready.json');
        return new Promise(resolve => setTimeout(resolve, 60000));
      });
    `);
    await writeFile(driverPath, `
      import { runSuite, testCommand } from ${JSON.stringify(new URL('../scripts/baseline.mjs', import.meta.url).href)};
      process.once('SIGUSR2', () => process.exit(23));
      await runSuite({ args: ['--test-concurrency=2', ...testCommand([${JSON.stringify(HUNG)}], { coverage: false })] });
    `);
    const ready = Promise.withResolvers();
    const watcher = watch(cwd, { signal: t.signal }, () => { if (existsSync(receipt)) ready.resolve(); });
    const stoppedWatching = once(watcher, 'close').then(() => assert.fail('se canceló la espera del worker'));
    const driver = spawn(process.execPath, [driverPath], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(driver, 'close');
    let stdout = '', stderr = '';
    driver.stdout.on('data', chunk => { stdout += chunk; });
    driver.stderr.on('data', chunk => { stderr += chunk; });
    try {
      await Promise.race([ready.promise, stoppedWatching, closed.then(exit => assert.fail(`el driver salió antes del worker: ${exit}`))]);
      const pids = await readPids(receipt);
      assert.equal(pids.length, 2);
      process.kill(-driver.pid, signal);
      const exit = await Promise.race([closed, stoppedWatching]);
      outcomes.push({ signal, exit, running: (await runningAfterSignals(pids)).length, stdout, stderr });
    } finally {
      watcher.close();
      if (driver.pid && driver.exitCode === null && driver.signalCode === null) cleanUpFixtures([driver.pid]);
      await closed.catch(() => {});
      cleanUpFixtures(await readPids(receipt));
    }
  }
  assert.deepEqual(outcomes, cases.map(([signal, exit]) => ({ signal, exit, running: 0, stdout: '', stderr: '' })));
});
