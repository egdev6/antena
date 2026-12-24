import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { main, runSuite } from '../scripts/baseline.mjs';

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

async function baseline(cwd, runner) {
  const out = [], err = [];
  const code = await main(['--no-coverage'], {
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
