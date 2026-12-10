// Única puerta hacia notarytool. Submit nunca espera ni reintenta; resume y
// diagnostics solo hacen consultas. Ningún error de la herramienta se vuelca en crudo.
import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkpointRef, optionalSubmission, outputs, positiveId, readCheckpoint, receiptFile, requireConfirmedAttempt, requireThat, runnerTemp, sha256, uuid, workDir, writeJson } from './macos-notary-checkpoint.mjs';

const env = process.env;
function keyPath() {
  requireThat(positiveId(env.GITHUB_RUN_ID) && positiveId(env.GITHUB_RUN_ATTEMPT), 'Contexto de Actions no válido.');
  return path.join(runnerTemp(), `antena-notary-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}.p8`);
}
function cleanup(file = keyPath()) {
  try { unlinkSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('No se pudo borrar la clave temporal de notarización.'); }
}
function withKey(operation) {
  const { APPLE_API_KEY_P8: p8, APPLE_API_KEY: keyId, APPLE_API_ISSUER: issuer } = env;
  requireThat(p8?.trim() && keyId?.trim() && issuer?.trim(), 'Faltan credenciales de la API de notarización.');
  const key = keyPath();
  const fd = openSync(key, 'wx', 0o600);
  try {
    try { writeFileSync(fd, p8); }
    finally { closeSync(fd); }
    return operation(['--key', key, '--key-id', keyId, '--issuer', issuer]);
  } finally {
    cleanup(key);
  }
}
function query(operation, operands, auth) {
  const flags = operation === 'log' ? [] : ['--output-format', 'json'];
  try {
    return JSON.parse(execFileSync('xcrun', ['notarytool', operation, ...operands, ...auth, ...flags], {
      encoding: 'utf8', timeout: operation === 'submit' ? 300_000 : 120_000, maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'], env: Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('APPLE_'))),
    }));
  } catch {
    if (operation === 'submit') throw new Error('Envío ambiguo: usa diagnostics y no vuelvas a enviar el DMG.');
    throw new Error(`No se pudo consultar notarytool ${operation}.`);
  }
}

function requireNoAppleSubmission(dmgName, auth) {
  const unavailable = 'No se pudo verificar el historial de notarización de Apple; no se enviará el DMG.';
  let response;
  try { response = query('history', [], auth); }
  catch { throw new Error(unavailable); }
  const history = response?.history;
  requireThat(Array.isArray(history) && history.every(entry => uuid(entry?.id) &&
    typeof entry.name === 'string' && entry.name.trim() &&
    typeof entry.status === 'string' && typeof entry.createdDate === 'string'), unavailable);

  // El historial solo veta coincidencias visibles; no demuestra que la lista
  // esté completa. La marca por versión sigue siendo la guarda inicial.
  const prior = history.find(entry => entry.name === dmgName);
  if (prior) {
    throw new Error(`Apple ya tiene un envío para ${dmgName} (UUID ${prior.id.toLowerCase()}); usa diagnostics y resume, sin reenviar el DMG.`);
  }
}

async function submit() {
  const ref = checkpointRef();
  requireConfirmedAttempt();
  const { dmg, manifest } = await readCheckpoint();
  const attempted = path.join(workDir(), 'submit-started');
  requireThat(env.GITHUB_RUN_ATTEMPT === '1' && !existsSync(attempted), 'Ya se intentó el envío de este checkpoint; usa diagnostics.');
  const submissionId = withKey(auth => {
    requireNoAppleSubmission(manifest.dmgName, auth);
    writeFileSync(attempted, '', { flag: 'wx' });
    const response = query('submit', [dmg], auth);
    requireThat(uuid(response?.id), 'Envío ambiguo: usa diagnostics y no vuelvas a enviar el DMG.');
    return response.id.toLowerCase();
  });
  console.log(`Envío de Apple: ${submissionId}`);
  // El recibo es el manifiesto completado con UUID e identidad del ZIP; el
  // checkpoint ya subido nunca se reescribe, ni siquiera si el envío es ambiguo.
  writeJson(receiptFile(), { ...manifest, ...ref, submissionId });
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY,
    `## DMG enviado (aún no apto para publicar)\n\n` +
    `Run: ${manifest.runId}, intento: ${manifest.runAttempt}, versión: ${manifest.version}\n\n` +
    `UUID: \`${submissionId}\` · SHA-256 enviado: \`${manifest.sha256}\`\n\n` +
    `Continúa con **macOS: reanudar notarización**. No reenvíes el DMG.\n`);
}
function info(id, auth) {
  const response = query('info', [id], auth);
  requireThat(uuid(response?.id) && response.id.toLowerCase() === id, 'Apple devolvió un UUID distinto del solicitado.');
  return response;
}
function check() {
  const id = optionalSubmission();
  const { DMG_SHA256: digest } = env;
  requireThat(id && sha256(digest), 'Se requiere UUID y SHA-256 del DMG validado.');
  const log = withKey(auth => {
    const { status } = info(id, auth);
    if (status === 'In Progress') {
      console.log('Envío en curso; vuelve a consultar sin reenviar.');
      return;
    }
    requireThat(status !== 'Invalid' && status !== 'Rejected', 'Apple rechazó el envío; consulta el log en diagnostics. No lo reenvíes.');
    requireThat(status === 'Accepted', 'Estado de notarización no reconocido.');
    try { return query('log', [id], auth); }
    catch { console.log('Apple aún no devolvió el log; vuelve a consultar sin reenviar.'); }
  });
  if (log === undefined) return;
  requireThat(uuid(log?.jobId) && log.jobId.toLowerCase() === id && log.status === 'Accepted' &&
    typeof log.sha256 === 'string' && log.sha256.toLowerCase() === digest,
  'El UUID, estado o SHA-256 del log de Apple no coincide con el checkpoint.');
  outputs({ accepted: 'true' });
  console.log(`Notarización aceptada para ${id}.`);
}
function diagnostics() {
  const id = optionalSubmission();
  withKey(auth => {
    const { history } = query('history', [], auth);
    requireThat(Array.isArray(history), 'Apple no devolvió un historial de envíos.');
    console.log(JSON.stringify({ history: history.slice(0, 20) }, null, 2));
    if (!id) return;
    const status = info(id, auth);
    console.log(JSON.stringify(status, null, 2));
    if (['Accepted', 'Rejected', 'Invalid'].includes(status.status)) console.log(JSON.stringify(query('log', [id], auth), null, 2));
  });
}

try {
  switch (process.argv[2]) {
    case 'submit': await submit(); break;
    case 'check': check(); break;
    case 'diagnostics': diagnostics(); break;
    case 'cleanup': cleanup(); break;
    default: throw new Error('Uso: macos-notary.mjs submit|check|diagnostics|cleanup');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
