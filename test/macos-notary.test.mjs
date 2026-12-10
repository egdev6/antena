// Ejercita las CLI de los workflows sin red ni herramientas de Apple. Solo los procesos
// externos se sustituyen; los manifiestos, permisos, hashes y salidas se leen del disco.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPO = 'egdev6/antena';
const SHA = 'a'.repeat(40);
const UUID = '01234567-0123-4567-89ab-0123456789ab';
const VERSION = '1.2.3';
const NAME = 'antena_1.2.3_universal.dmg';
const historyEntry = (name, status = 'Accepted') => ({ id: UUID, name, status, createdDate: '2026-10-30T12:00:00.000Z' });
const historyJson = (...entries) => JSON.stringify({ message: 'Successfully received submission history.', history: entries });
const quorbHistory = length => Array.from({ length }, (_, i) => ({
  ...historyEntry(`Quorb_4.2.${i}_aarch64.dmg`),
  id: `00112233-0000-4000-8000-${String(i).padStart(12, '0')}`,
}));
const BYTES = 'fixture signed DMG';
const digest = value => createHash('sha256').update(value).digest('hex');
const SIGNING_KEYS = ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory', 'com.apple.security.cs.disable-library-validation'];
const manifest = { schema: 1, repository: REPO, runId: '400', runAttempt: '1', sourceSha: SHA, version: VERSION, dmgName: NAME, size: Buffer.byteLength(BYTES), sha256: digest(BYTES) };
const checkpoint = { id: 501, expired: false, name: 'macos-notary-checkpoint-400-1', digest: 'sha256:' + digest('checkpoint zip') };
const receipt = { id: 502, expired: false, name: 'macos-notary-receipt-400-1', digest: 'sha256:' + digest('receipt zip') };
const attempt = { id: 503, expired: false, name: `macos-notary-attempt-${VERSION}`, workflow_run: { id: 400 } };
const attemptsEndpoint = `repos/${REPO}/actions/artifacts?name=${attempt.name}&per_page=1`;
const checkpointRef = { checkpointId: '501', checkpointDigest: digest('checkpoint zip') };
const producer = { id: 400, run_attempt: 1, path: '.github/workflows/release.yml', event: 'workflow_dispatch', status: 'completed', conclusion: 'cancelled', head_branch: 'main', head_sha: SHA, repository: { full_name: REPO }, head_repository: { full_name: REPO } };
const draft = { id: 'RE_test', tagName: 'v1.2.3', isDraft: true, targetCommitish: SHA, assets: [] };

function mockTools() {
  const { mode, github, archives, draft, metadata, entitlements, uuid, hash, appleHistory } = JSON.parse(readFileSync(process.env.PLAN, 'utf8'));
  cp.execFileSync = (command, args, opts) => {
    appendFileSync(process.env.CALLS, JSON.stringify([command, ...args]) + '\n');
    const write = data => {
      if (typeof opts.stdio?.[1] === 'number') writeFileSync(opts.stdio[1], data);
      else return data;
    };
    if (command === 'gh') {
      if (args[0] === 'api' && Object.hasOwn(github, args[1])) return write(github[args[1]]);
      if (args[0] === 'release' && args[1] === 'view') return JSON.stringify(draft);
      if (args[0] === 'release' && args[1] === 'upload') return '';
    }
    if (command === 'unzip') {
      const files = archives[readFileSync(args[1], 'utf8')];
      if (args[0] === '-Z1') return Object.keys(files).join('\n') + '\n';
      if (args[0] === '-p' && Object.hasOwn(files, args[2])) return write(files[args[2]]);
    }
    if (command === 'xcrun' && args[0] === 'notarytool') {
      const key = args[args.indexOf('--key') + 1];
      const modeOk = process.platform === 'win32' || (statSync(key).mode & 0o777) === 0o600;
      if (!modeOk || readFileSync(key, 'utf8') !== 'synthetic p8' || Object.keys(opts.env).some(k => k.startsWith('APPLE_'))) {
        throw new Error('test: la clave debe ser 0600 y no heredarse por env');
      }
      if (args[1] === 'submit') {
        if (mode === 'ambiguous') throw new Error('synthetic p8: ambiguous submit');
        return JSON.stringify({ id: uuid });
      }
      if (args[1] === 'history') {
        if (mode === 'history-error') throw new Error('synthetic p8: history not available');
        return appleHistory;
      }
      if (args[1] === 'info') return JSON.stringify({ id: uuid, status: mode === 'progress' ? 'In Progress' : mode === 'rejected' ? 'Invalid' : 'Accepted' });
      if (args[1] === 'log') {
        if (mode === 'no-log') throw new Error('synthetic p8: log not available');
        return JSON.stringify({ jobId: uuid, status: 'Accepted', sha256: mode === 'wrong-hash' ? '0'.repeat(64) : hash });
      }
    }
    if (command === 'codesign') {
      if (args[0] === '--verify') return '';
      // Since macOS 12, `codesign -d --entitlements -` prints a human-readable dump unless --xml is passed.
      if (args.includes('--entitlements') && args.includes('--xml')) return 'plist fixture';
    }
    // lipo takes the input file before -verify_arch (lipo <file> -verify_arch arm64 x86_64);
    // the reverse order makes lipo read the path as an architecture and fail on a real Mac.
    if (command === 'lipo' && path.basename(args[0] ?? '') === 'node' && args[1] === '-verify_arch'
      && args.slice(2).join(' ') === 'arm64 x86_64') return '';
    if (command === 'plutil') return JSON.stringify(opts.input ? (mode === 'no-jit' ? {} : entitlements) : metadata);
    throw new Error('test: comando inesperado ' + [command, ...args].join(' '));
  };
  cp.spawnSync = (command, args) => {
    if (command !== 'codesign' || args[0] !== '--display') throw new Error('test: se esperaba codesign --display');
    appendFileSync(process.env.CALLS, JSON.stringify([command, ...args]) + '\n');
    const team = mode === 'foreign-node' && path.basename(args.at(-1)) === 'node' ? 'OTHERTEAM0' : 'SRD8T33RU5';
    return { status: 0, stdout: '', stderr: `Authority=Developer ID Application: Example (${team})\nTeamIdentifier=${team}\nCodeDirectory v=20500 size=128 flags=0x10000(runtime) hashes=1+3\n` };
  };
  syncBuiltinESMExports();
}

function fixture(t, runId = '400') {
  const dir = mkdtempSync(path.join(tmpdir(), 'antena-macos-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const planPath = path.join(dir, 'plan.json');
  const calls = path.join(dir, 'calls');
  const output = path.join(dir, 'output');
  const app = path.join(dir, 'antena.app');
  const work = path.join(dir, 'antena-notary');
  const key = path.join(dir, `antena-notary-${runId}-1.p8`);
  const dmg = path.join(dir, NAME);
  mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  for (const name of ['antena', 'node']) writeFileSync(path.join(app, 'Contents', 'MacOS', name), 'Mach-O fixture');
  writeFileSync(path.join(app, 'Contents', 'Info.plist'), 'plist fixture');
  writeFileSync(dmg, BYTES);
  const preload = path.join(dir, 'mock.mjs');
  writeFileSync(preload, `import cp from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
(${mockTools.toString()})();\n`);
  const prefix = `repos/${REPO}/actions`;
  const runEndpoint = `${prefix}/runs/400/attempts/1`;
  const artifactsEndpoint = art => `${prefix}/runs/400/artifacts?name=${art.name}`;
  const artifactList = (...artifacts) => JSON.stringify({ total_count: artifacts.length, artifacts });
  const plan = {
    uuid: UUID, hash: manifest.sha256, draft, appleHistory: historyJson(historyEntry('fixture.dmg')),
    metadata: { CFBundleIdentifier: 'es.egdev.antena', CFBundleShortVersionString: VERSION },
    entitlements: Object.fromEntries(SIGNING_KEYS.map(k => [k, true])),
    github: {
      [attemptsEndpoint]: artifactList(),
      [runEndpoint]: JSON.stringify(producer),
      [artifactsEndpoint(checkpoint)]: artifactList(checkpoint),
      [artifactsEndpoint(receipt)]: artifactList(receipt),
      [`${prefix}/artifacts/501/zip`]: 'checkpoint zip',
      [`${prefix}/artifacts/502/zip`]: 'receipt zip',
    },
    archives: {
      'checkpoint zip': { 'manifest.json': JSON.stringify(manifest), [NAME]: BYTES },
      'receipt zip': { 'receipt.json': JSON.stringify({ ...manifest, ...checkpointRef, submissionId: UUID }) },
    },
  };
  const run = (script, args, env = {}, mode) => {
    writeFileSync(planPath, JSON.stringify({ ...plan, mode }));
    writeFileSync(calls, '');
    writeFileSync(output, '');
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(ROOT, 'scripts', `macos-${script}.mjs`), ...args], {
      cwd: dir, encoding: 'utf8', timeout: 15_000,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PLAN: planPath, CALLS: calls, RUNNER_TEMP: dir, GITHUB_OUTPUT: output,
        GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: REPO, GITHUB_SHA: SHA, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: '1',
        SOURCE_RUN_ID: '400', SOURCE_RUN_ATTEMPT: '1', VERSION, DMG: dmg, ...env,
      },
    });
    const callList = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const out = readFileSync(output, 'utf8');
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, out, calls: callList };
  };
  return { app, work, dmg, key, plan, run, prefix, runEndpoint, artifactsEndpoint, artifactList };
}
const credentials = { APPLE_API_KEY_P8: 'synthetic p8', APPLE_API_KEY: 'synthetic-id', APPLE_API_ISSUER: 'synthetic-issuer' };
const auth = f => ['--key', f.key, '--key-id', credentials.APPLE_API_KEY, '--issuer', credentials.APPLE_API_ISSUER];
const historyCall = f => ['xcrun', 'notarytool', 'history', ...auth(f), '--output-format', 'json'];
const priorSubmission = `Apple ya tiene un envío para ${NAME} (UUID ${UUID}); usa diagnostics y resume, sin reenviar el DMG.`;
const unverifiableHistory = 'No se pudo verificar el historial de notarización de Apple; no se enviará el DMG.';
const checkpointEnv = { CHECKPOINT_ID: checkpointRef.checkpointId, CHECKPOINT_DIGEST: checkpointRef.checkpointDigest };
const attemptEnv = { ATTEMPT_ID: String(attempt.id) };
const sourceEnv = { SOURCE_SHA: SHA, ...checkpointEnv, RECEIPT_ID: String(receipt.id), RECEIPT_DIGEST: digest('receipt zip') };
const submissionEnv = { ...credentials, SUBMISSION_ID: UUID, DMG_SHA256: manifest.sha256 };
const ok = (result, stdout = '', out = '') => {
  assert.deepEqual({ status: result.status, stdout: result.stdout, stderr: result.stderr, out: result.out }, { status: 0, stdout, stderr: '', out });
};
const fail = (result, stderr) => {
  assert.deepEqual({ status: result.status, stdout: result.stdout, stderr: result.stderr, out: result.out }, { status: 1, stdout: '', stderr: stderr + '\n', out: '' });
};
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

test('macOS stage y submit guardan los bytes antes de enviar una vez sin esperar, y ligan el recibo al artifact', t => {
  const f = fixture(t);
  const stage = f.run('notary-checkpoint', ['stage']);
  ok(stage);
  assert.deepEqual(stage.calls, [['gh', 'api', attemptsEndpoint]]);
  const dmg = path.join(f.work, 'checkpoint', NAME);
  const manifestPath = path.join(f.work, 'checkpoint', 'manifest.json');
  assert.equal(readFileSync(dmg, 'utf8'), BYTES);
  assert.deepEqual(readJson(manifestPath), manifest);
  assert.deepEqual(readJson(path.join(f.work, 'attempt.json')), manifest);
  const missing = f.run('notary-checkpoint', ['confirm-attempt'], attemptEnv);
  fail(missing, 'La marca de intento de notarización no está confirmada; no se enviará el DMG.');
  assert.deepEqual(missing.calls, [['gh', 'api', attemptsEndpoint]]);
  const beforeConfirmation = f.run('notary', ['submit'], { ...credentials, ...checkpointEnv });
  fail(beforeConfirmation, 'La marca de intento de notarización no está confirmada; no se enviará el DMG.');
  assert.deepEqual(beforeConfirmation.calls, []);
  assert.equal(existsSync(path.join(f.work, 'receipt.json')), false);
  assert.equal(existsSync(f.key), false);
  f.plan.github[attemptsEndpoint] = f.artifactList(attempt);
  const confirmed = f.run('notary-checkpoint', ['confirm-attempt'], attemptEnv);
  ok(confirmed, '', 'attempt_id=503\n');
  assert.deepEqual(confirmed.calls, [['gh', 'api', attemptsEndpoint]]);
  // Un envío de Antena de otra versión no bloquea esta.
  f.plan.appleHistory = historyJson(historyEntry('antena_1.2.2_universal.dmg'));
  const r = f.run('notary', ['submit'], { ...credentials, ...checkpointEnv, ...attemptEnv });
  ok(r, `Envío de Apple: ${UUID}\n`);
  assert.deepEqual(r.calls, [historyCall(f), ['xcrun', 'notarytool', 'submit', dmg, ...auth(f), '--output-format', 'json']]);
  assert.deepEqual(readJson(path.join(f.work, 'receipt.json')), { ...manifest, ...checkpointRef, submissionId: UUID });
  assert.deepEqual(readJson(manifestPath), manifest, 'el manifiesto inmutable no cambia');
  assert.equal(existsSync(f.key), false);
});

test('macOS submit no usa Apple si cambian los bytes ni reintenta un envío ambiguo', t => {
  const f = fixture(t);
  ok(f.run('notary-checkpoint', ['stage']));
  const dmg = path.join(f.work, 'checkpoint', NAME);
  const env = { ...credentials, ...checkpointEnv, ...attemptEnv };
  writeFileSync(dmg, 'X'.repeat(BYTES.length));
  const corrupt = f.run('notary', ['submit'], env);
  fail(corrupt, 'El tamaño o SHA-256 del DMG no coincide con el checkpoint.');
  assert.deepEqual(corrupt.calls, []);
  writeFileSync(dmg, BYTES);
  const r = f.run('notary', ['submit'], env, 'ambiguous');
  fail(r, 'Envío ambiguo: usa diagnostics y no vuelvas a enviar el DMG.');
  assert.deepEqual(r.calls, [historyCall(f), ['xcrun', 'notarytool', 'submit', dmg, ...auth(f), '--output-format', 'json']]);
  assert.equal(existsSync(path.join(f.work, 'receipt.json')), false);
  assert.equal(existsSync(f.key), false);
  const retry = f.run('notary', ['submit'], env);
  fail(retry, 'Ya se intentó el envío de este checkpoint; usa diagnostics.');
  assert.deepEqual(retry.calls, []);
  assert.equal(readFileSync(dmg, 'utf8'), BYTES);
  writeFileSync(f.key, 'synthetic p8');
  ok(f.run('notary', ['cleanup']));
  ok(f.run('notary', ['cleanup']));
  assert.equal(existsSync(f.key), false);
});

test('macOS submit never sends a second checkpoint for an ambiguous release', t => {
  const first = fixture(t);
  ok(first.run('notary-checkpoint', ['stage']));
  first.plan.github[attemptsEndpoint] = first.artifactList(attempt);
  const submitted = first.run('notary', ['submit'], { ...credentials, ...checkpointEnv, ...attemptEnv }, 'ambiguous');
  fail(submitted, 'Envío ambiguo: usa diagnostics y no vuelvas a enviar el DMG.');
  assert.deepEqual(submitted.calls.map(call => call.slice(0, 3)), [['xcrun', 'notarytool', 'history'], ['xcrun', 'notarytool', 'submit']]);
  assert.equal(existsSync(path.join(first.work, 'receipt.json')), false);

  // Runner y run distintos, igual versión y DMG. La API conserva la marca
  // subida antes del envío aun sin recibo, no el archivo local submit-started.
  const second = fixture(t);
  second.plan.github[attemptsEndpoint] = first.plan.github[attemptsEndpoint];
  const nextRun = { GITHUB_RUN_ID: '401', CHECKPOINT_ID: '601', ATTEMPT_ID: '603' };
  const stage = second.run('notary-checkpoint', ['stage'], nextRun);
  const duplicate = second.run('notary', ['submit'], { ...credentials, ...checkpointEnv, ...nextRun });
  assert.deepEqual(duplicate.calls, [], 'el segundo run no llega a notarytool');
  assert.equal(existsSync(path.join(second.work, 'receipt.json')), false);
  assert.equal(existsSync(path.join(second.work, 'attempt.json')), false);
  fail(stage, `Ya hay un intento de notarización para v${VERSION}; usa diagnostics y resume, sin reenviar el DMG.`);
  assert.deepEqual(stage.calls, [['gh', 'api', attemptsEndpoint]]);
  fail(duplicate, 'La marca de intento de notarización no está confirmada; no se enviará el DMG.');
});

function assertHistoryBlocked(result, f, message) {
  assert.deepEqual(result.calls, [historyCall(f)], 'solo se consulta el historial; nunca se llama a submit');
  fail(result, message);
  assert.equal(existsSync(path.join(f.work, 'submit-started')), false);
  assert.equal(existsSync(path.join(f.work, 'receipt.json')), false);
  assert.equal(existsSync(f.key), false);
  assert.equal(readFileSync(path.join(f.work, 'checkpoint', NAME), 'utf8'), BYTES);
}

test('macOS refuses a repeat dispatch after GitHub purges the attempt marker', t => {
  const first = fixture(t);
  ok(first.run('notary-checkpoint', ['stage']));
  first.plan.github[attemptsEndpoint] = first.artifactList(attempt);
  ok(first.run('notary-checkpoint', ['confirm-attempt'], attemptEnv), '', 'attempt_id=503\n');
  const submitted = first.run('notary', ['submit'], { ...credentials, ...checkpointEnv, ...attemptEnv }, 'ambiguous');
  fail(submitted, 'Envío ambiguo: usa diagnostics y no vuelvas a enviar el DMG.');
  assert.equal(submitted.calls.filter(call => call[2] === 'submit').length, 1);
  assert.equal(existsSync(path.join(first.work, 'receipt.json')), false);

  const repeat = fixture(t, '401');
  // El listado inicial está vacío: GitHub purgó la marca 503. Apple sí conservó el envío.
  const newAttempt = { ...attempt, id: 603, workflow_run: { id: 401 } };
  ok(repeat.run('notary-checkpoint', ['stage']));
  repeat.plan.github[attemptsEndpoint] = repeat.artifactList(newAttempt);
  ok(repeat.run('notary-checkpoint', ['confirm-attempt'], { ATTEMPT_ID: '603' }), '', 'attempt_id=603\n');
  repeat.plan.appleHistory = historyJson(historyEntry(NAME, 'In Progress'));
  const blocked = repeat.run('notary', ['submit'], {
    ...credentials, CHECKPOINT_ID: '601', CHECKPOINT_DIGEST: digest('second checkpoint zip'), ATTEMPT_ID: '603',
  });
  assertHistoryBlocked(blocked, repeat, priorSubmission);
});

test('a verified first Antena attempt is not blocked by 100 unrelated Quorb submissions', t => {
  const f = fixture(t);
  ok(f.run('notary-checkpoint', ['stage']));
  f.plan.github[attemptsEndpoint] = f.artifactList(attempt);
  ok(f.run('notary-checkpoint', ['confirm-attempt'], attemptEnv), '', 'attempt_id=503\n');
  f.plan.appleHistory = historyJson(...quorbHistory(100));
  const result = f.run('notary', ['submit'], { ...credentials, ...checkpointEnv, ...attemptEnv });
  ok(result, `Envío de Apple: ${UUID}\n`);
  assert.deepEqual(result.calls, [historyCall(f), ['xcrun', 'notarytool', 'submit', path.join(f.work, 'checkpoint', NAME), ...auth(f), '--output-format', 'json']]);
  assert.equal(readJson(path.join(f.work, 'receipt.json')).submissionId, UUID);
  assert.equal(existsSync(f.key), false);
});

test('101 unrelated Apple history entries and pagination metadata do not veto Antena', t => {
  const f = fixture(t);
  ok(f.run('notary-checkpoint', ['stage']));
  f.plan.github[attemptsEndpoint] = f.artifactList(attempt);
  ok(f.run('notary-checkpoint', ['confirm-attempt'], attemptEnv), '', 'attempt_id=503\n');
  f.plan.appleHistory = JSON.stringify({ history: quorbHistory(101), links: { next: 'unread-page' } });
  const result = f.run('notary', ['submit'], { ...credentials, ...checkpointEnv, ...attemptEnv });
  ok(result, `Envío de Apple: ${UUID}\n`);
  assert.deepEqual(result.calls, [historyCall(f), ['xcrun', 'notarytool', 'submit', path.join(f.work, 'checkpoint', NAME), ...auth(f), '--output-format', 'json']]);
  assert.equal(readJson(path.join(f.work, 'receipt.json')).submissionId, UUID);
  assert.equal(existsSync(f.key), false);
});

test('macOS blocks the same DMG name at the end of a 150-entry history regardless of status', t => {
  const f = fixture(t);
  ok(f.run('notary-checkpoint', ['stage']));
  for (const status of ['Accepted', 'Invalid', 'In Progress']) {
    f.plan.appleHistory = historyJson(...quorbHistory(149), historyEntry(NAME, status));
    const result = f.run('notary', ['submit'], { ...credentials, ...checkpointEnv, ...attemptEnv });
    assertHistoryBlocked(result, f, priorSubmission);
  }
});

test('macOS fails closed if Apple history cannot be fetched or validated', t => {
  const f = fixture(t);
  ok(f.run('notary-checkpoint', ['stage']));
  const env = { ...credentials, ...checkpointEnv, ...attemptEnv };
  assertHistoryBlocked(f.run('notary', ['submit'], env, 'history-error'), f, unverifiableHistory);
  for (const response of [
    '{', '{}', JSON.stringify({ history: {} }), historyJson({ ...historyEntry('fixture.dmg'), name: null }),
  ]) {
    f.plan.appleHistory = response;
    assertHistoryBlocked(f.run('notary', ['submit'], env), f, unverifiableHistory);
  }
});

test('macOS stage falla cerrado si GitHub no confirma que la versión está libre', t => {
  const f = fixture(t);
  for (const response of [undefined, '{', JSON.stringify({ total_count: 0 }), f.artifactList({ ...attempt, name: 'otro-artefacto' })]) {
    f.plan.github[attemptsEndpoint] = response;
    const stage = f.run('notary-checkpoint', ['stage']);
    fail(stage, 'No se pudo comprobar el intento de notarización en GitHub; no se enviará el DMG.');
    assert.deepEqual(stage.calls, [['gh', 'api', attemptsEndpoint]]);
    assert.equal(existsSync(f.work), false);
  }
});

test('macOS preflight autentica un productor de main terminado aunque se cancelase, sin secretos Apple', t => {
  const f = fixture(t);
  const r = f.run('notary-checkpoint', ['preflight']);
  ok(r, '', `source_sha=${SHA}\ncheckpoint_id=501\ncheckpoint_digest=${checkpointRef.checkpointDigest}\nreceipt_id=502\nreceipt_digest=${sourceEnv.RECEIPT_DIGEST}\n`);
  assert.deepEqual(r.calls, [f.runEndpoint, f.artifactsEndpoint(checkpoint), f.artifactsEndpoint(receipt)].map(endpoint => ['gh', 'api', endpoint]));
  f.plan.github[f.runEndpoint] = JSON.stringify({ ...producer, head_repository: { full_name: 'fork/antena' } });
  const foreign = f.run('notary-checkpoint', ['preflight']);
  fail(foreign, 'El run indicado no es un intento terminado de Release en main de este repositorio.');
  assert.deepEqual(foreign.calls, [['gh', 'api', f.runEndpoint]]);
  const badRef = f.run('notary-checkpoint', ['preflight'], { GITHUB_REF: 'refs/heads/feature' });
  fail(badRef, 'La operación solo admite main.');
  assert.deepEqual(badRef.calls, []);
  assert.equal(existsSync(f.work), false);
});

test('macOS restore valida digest, archivos, SHA y recibo antes de devolver DMG y UUID', t => {
  const f = fixture(t);
  const r = f.run('notary-checkpoint', ['restore'], sourceEnv);
  const dmg = path.join(f.work, 'checkpoint', NAME);
  ok(r, '', `dmg=${dmg}\nsha256=${manifest.sha256}\nsubmission_id=${UUID}\n`);
  assert.equal(readFileSync(dmg, 'utf8'), BYTES);
  assert.deepEqual(r.calls.filter(([cmd]) => cmd === 'gh'), [501, 502].map(id => ['gh', 'api', `${f.prefix}/artifacts/${id}/zip`]));
  assert.ok(r.calls.every(([cmd]) => cmd === 'gh' || cmd === 'unzip'));
});

test('macOS restore no abre un ZIP con digest distinto ni acepta un UUID distinto del recibo', t => {
  const f = fixture(t);
  const r = f.run('notary-checkpoint', ['restore'], { ...sourceEnv, CHECKPOINT_DIGEST: '0'.repeat(64) });
  fail(r, 'El digest del ZIP del checkpoint no coincide.');
  assert.deepEqual(r.calls, [['gh', 'api', `${f.prefix}/artifacts/501/zip`]]);
  assert.equal(existsSync(path.join(f.work, 'checkpoint', NAME)), false);
  const other = fixture(t);
  const r2 = other.run('notary-checkpoint', ['restore'], { ...sourceEnv, SUBMISSION_ID: 'ffffffff-ffff-ffff-ffff-ffffffffffff' });
  fail(r2, 'El UUID indicado no coincide con el recibo.');
  assert.ok(r2.calls.every(([cmd]) => cmd === 'gh' || cmd === 'unzip'));
});

test('macOS restore recupera un envío ambiguo solo con un UUID explícito si no hay recibo', t => {
  const f = fixture(t);
  f.plan.github[f.artifactsEndpoint(receipt)] = f.artifactList();
  const r = f.run('notary-checkpoint', ['preflight']);
  fail(r, 'No hay recibo: localiza el UUID en diagnostics sin volver a enviar.');
  assert.equal(r.calls.length, 3);
  ok(f.run('notary-checkpoint', ['preflight'], { SUBMISSION_ID: UUID }), '',
    `source_sha=${SHA}\ncheckpoint_id=501\ncheckpoint_digest=${checkpointRef.checkpointDigest}\nreceipt_id=\nreceipt_digest=\n`);
  ok(f.run('notary-checkpoint', ['restore'], { ...sourceEnv, RECEIPT_ID: '', RECEIPT_DIGEST: '', SUBMISSION_ID: UUID }), '',
    `dmg=${path.join(f.work, 'checkpoint', NAME)}\nsha256=${manifest.sha256}\nsubmission_id=${UUID}\n`);
});

test('macOS check permite grapar solo con Accepted y un log Apple que liga UUID y SHA-256', t => {
  const f = fixture(t);
  const info = ['xcrun', 'notarytool', 'info', UUID, ...auth(f), '--output-format', 'json'];
  const log = ['xcrun', 'notarytool', 'log', UUID, ...auth(f)];
  for (const [mode, stdout, out, calls] of [
    [undefined, `Notarización aceptada para ${UUID}.\n`, 'accepted=true\n', [info, log]],
    ['progress', 'Envío en curso; vuelve a consultar sin reenviar.\n', '', [info]],
    ['no-log', 'Apple aún no devolvió el log; vuelve a consultar sin reenviar.\n', '', [info, log]],
  ]) {
    const r = f.run('notary', ['check'], submissionEnv, mode);
    ok(r, stdout, out);
    assert.deepEqual(r.calls, calls);
    assert.equal(existsSync(f.key), false);
  }
  const changed = f.run('notary', ['check'], submissionEnv, 'wrong-hash');
  fail(changed, 'El UUID, estado o SHA-256 del log de Apple no coincide con el checkpoint.');
  assert.deepEqual(changed.calls, [info, log]);
  const rejected = f.run('notary', ['check'], submissionEnv, 'rejected');
  fail(rejected, 'Apple rechazó el envío; consulta el log en diagnostics. No lo reenvíes.');
  assert.deepEqual(rejected.calls, [info]);
  assert.equal(existsSync(f.key), false);
});

test('macOS check rejects Accepted info for a different UUID before fetching log', t => {
  const f = fixture(t);
  const out = f.run('notary', ['check'], { ...submissionEnv, SUBMISSION_ID: 'ffffffff-ffff-ffff-ffff-ffffffffffff' });
  fail(out, 'Apple devolvió un UUID distinto del solicitado.');
  assert.deepEqual(out.calls.map(call => call.slice(0, 3)), [['xcrun', 'notarytool', 'info']]);
  assert.equal(existsSync(f.key), false);
});

test('macOS diagnostics solo lee historial/info/log y valida UUID antes de usar Apple', t => {
  const f = fixture(t);
  const run = f.run('notary', ['diagnostics'], { ...credentials, SUBMISSION_ID: UUID });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.equal(run.out, '');
  assert.match(run.stdout, /fixture\.dmg/);
  assert.match(run.stdout, new RegExp(manifest.sha256));
  assert.deepEqual(run.calls, [
    ['xcrun', 'notarytool', 'history', ...auth(f), '--output-format', 'json'],
    ['xcrun', 'notarytool', 'info', UUID, ...auth(f), '--output-format', 'json'],
    ['xcrun', 'notarytool', 'log', UUID, ...auth(f)],
  ]);
  const bad = f.run('notary', ['diagnostics'], { ...credentials, SUBMISSION_ID: 'not-a-uuid' });
  fail(bad, 'El UUID de notarización no es válido.');
  assert.deepEqual(bad.calls, []);
  assert.equal(existsSync(f.key), false);
});

test('macOS attach revalida el mismo borrador y no pisa un asset ni crea una release', t => {
  const f = fixture(t);
  const checkDraft = ['gh', 'release', 'view', 'v1.2.3', '--repo', REPO, '--json', 'id,tagName,isDraft,targetCommitish,assets'];
  const check = f.run('notary-checkpoint', ['draft'], { SOURCE_SHA: SHA });
  ok(check, '', 'release_id=RE_test\n');
  assert.deepEqual(check.calls, [checkDraft]);
  const env = { SOURCE_SHA: SHA, RELEASE_ID: draft.id };
  const attach = f.run('notary-checkpoint', ['attach'], env);
  ok(attach);
  assert.deepEqual(attach.calls, [checkDraft, ['gh', 'release', 'upload', 'v1.2.3', f.dmg, '--repo', REPO]]);
  for (const change of [{ isDraft: false }, { id: 'RE_other' }, { assets: [{ name: NAME }] }, { targetCommitish: 'main' }]) {
    f.plan.draft = { ...draft, ...change };
    const bad = f.run('notary-checkpoint', ['attach'], env);
    fail(bad, 'Se requiere el mismo borrador de versión y commit, sin un DMG del mismo nombre.');
    assert.deepEqual(bad.calls, [checkDraft]);
    assert.equal(readFileSync(f.dmg, 'utf8'), BYTES);
  }
});

test('macOS verify comprueba app y Node universal, rechaza otro team o un sidecar sin JIT', t => {
  const f = fixture(t);
  const node = path.join(f.app, 'Contents', 'MacOS', 'node');
  const r = f.run('verify', ['app', f.app]);
  ok(r);
  assert.ok(r.calls.some(call => call.join(' ') === `codesign --verify --deep --strict --all-architectures ${f.app}`));
  assert.ok(r.calls.some(call => call.join(' ') === `codesign --verify --deep --strict --all-architectures ${node}`));
  assert.deepEqual(r.calls.filter(call => call[1] === '--display' && call.includes('--entitlements')).map(call => call[call.indexOf('--architecture') + 1]), ['arm64', 'x86_64']);
  fail(f.run('verify', ['app', f.app], {}, 'foreign-node'), 'Firma Developer ID Application inesperada en node (equipo SRD8T33RU5).');
  fail(f.run('verify', ['app', f.app], {}, 'no-jit'), 'Los entitlements del sidecar Node no son los tres esperados.');
});
