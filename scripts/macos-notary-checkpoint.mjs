// Checkpoint inmutable de Release (#244) y restauración en un runner nuevo. Ni este
// script ni el preflight necesitan credenciales de Apple.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, constants, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const MAX_DMG = 512 * 1024 * 1024;
const MAX_JSON = 16 * 1024;
const attemptUnconfirmed = 'La marca de intento de notarización no está confirmada; no se enviará el DMG.';
export const positiveId = value => (typeof value === 'string' || typeof value === 'number') &&
  /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
export const sha256 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const gitSha = value => /^[0-9a-f]{40}$/.test(value ?? '');
export const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
const requireMain = () => requireThat(env.GITHUB_REF === 'refs/heads/main', 'La operación solo admite main.');
export function runnerTemp() {
  requireThat(path.isAbsolute(env.RUNNER_TEMP ?? '') && !/[\r\n]/.test(env.RUNNER_TEMP), 'RUNNER_TEMP no válido.');
  return env.RUNNER_TEMP;
}
export const workDir = () => path.join(runnerTemp(), 'antena-notary');
export const receiptFile = () => path.join(workDir(), 'receipt.json');
const attemptFile = () => path.join(workDir(), 'attempt.json');
export const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
export const outputs = values => appendFileSync(env.GITHUB_OUTPUT, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''));

function releaseContext() {
  requireMain();
  const { GITHUB_REPOSITORY: repository, VERSION: version } = env;
  requireThat(/^[\w.-]+\/[\w.-]+$/.test(repository ?? ''), 'Repositorio de GitHub no válido.');
  requireThat(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? ''), 'Versión no válida (sin «v»).');
  return { repository, version, dmgName: `antena_${version}_universal.dmg` };
}
function runContext(resuming) {
  const context = releaseContext();
  const runId = resuming ? env.SOURCE_RUN_ID : env.GITHUB_RUN_ID;
  const runAttempt = resuming ? env.SOURCE_RUN_ATTEMPT : env.GITHUB_RUN_ATTEMPT;
  requireThat(positiveId(runId) && positiveId(runAttempt), 'El run ID y el número de intento deben ser enteros positivos.');
  return { ...context, runId, runAttempt };
}
export function checkpointRef() {
  const { CHECKPOINT_ID: checkpointId, CHECKPOINT_DIGEST: digest } = env;
  const checkpointDigest = digest?.replace(/^sha256:/, '');
  requireThat(positiveId(checkpointId) && sha256(checkpointDigest), 'El checkpoint debe estar subido antes de continuar.');
  return { checkpointId, checkpointDigest };
}
function checkpointDir() { return path.join(workDir(), 'checkpoint'); }
function metadata(file) {
  const stat = lstatSync(file);
  requireThat(stat.isFile() && stat.size <= MAX_JSON, 'Metadatos de notarización no válidos.');
  return JSON.parse(readFileSync(file, 'utf8'));
}
async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function validDmg(file, expected) {
  const stat = lstatSync(file);
  return stat.isFile() && stat.size === expected.size && await fileDigest(file) === expected.sha256;
}
async function stage() {
  const context = runContext(false);
  const { DMG: original, GITHUB_SHA: sourceSha } = env;
  requireThat(gitSha(sourceSha) && original && path.basename(original) === context.dmgName, 'Contexto o nombre del DMG inesperado.');
  const stat = lstatSync(original);
  requireThat(stat.isFile() && stat.size > 0 && stat.size <= MAX_DMG, 'El DMG no es un archivo regular dentro del límite de 512 MiB.');
  requireThat(versionAttempts(context).total_count === 0,
    `Ya hay un intento de notarización para v${context.version}; usa diagnostics y resume, sin reenviar el DMG.`);
  mkdirSync(workDir());
  mkdirSync(checkpointDir());
  const dmg = path.join(checkpointDir(), context.dmgName);
  copyFileSync(original, dmg, constants.COPYFILE_EXCL);
  const manifest = { schema: 1, ...context, sourceSha, size: stat.size, sha256: await fileDigest(dmg) };
  writeJson(path.join(checkpointDir(), 'manifest.json'), manifest);
  writeJson(attemptFile(), manifest);
}
export async function readCheckpoint(resuming = false) {
  const context = runContext(resuming);
  const sourceSha = resuming ? env.SOURCE_SHA : env.GITHUB_SHA;
  const manifest = metadata(path.join(checkpointDir(), 'manifest.json'));
  requireThat(manifest?.schema === 1 && gitSha(sourceSha) && manifest.sourceSha === sourceSha &&
    Object.entries(context).every(([key, value]) => manifest[key] === value) &&
    Number.isSafeInteger(manifest.size) && manifest.size > 0 && manifest.size <= MAX_DMG && sha256(manifest.sha256),
  'El manifiesto del checkpoint no coincide con el run y la versión.');
  const dmg = path.join(checkpointDir(), context.dmgName);
  requireThat(await validDmg(dmg, manifest), 'El tamaño o SHA-256 del DMG no coincide con el checkpoint.');
  return { dmg, manifest };
}

function command(tool, args, { timeout = 60_000, fd } = {}) {
  try {
    return execFileSync(tool, args, { encoding: 'utf8', timeout, maxBuffer: 1024 * 1024, stdio: ['ignore', fd ?? 'pipe', 'pipe'] });
  } catch {
    // Los argumentos/errores de gh no se vuelcan en el registro.
    throw new Error(`Falló ${tool} al comprobar o transferir un artefacto de release.`);
  }
}
const githubJson = (...args) => JSON.parse(command('gh', args));

// Release serializa los runs: el check global y la subida de la marca no pueden
// solaparse con otro productor. No limitar la búsqueda al run ni omitir marcas caducadas.
function versionAttempts({ repository, version }) {
  const name = `macos-notary-attempt-${version}`;
  const message = 'No se pudo comprobar el intento de notarización en GitHub; no se enviará el DMG.';
  let result;
  try { result = githubJson('api', `repos/${repository}/actions/artifacts?name=${name}&per_page=1`); }
  catch { throw new Error(message); }
  const count = result?.total_count;
  requireThat(Number.isSafeInteger(count) && count >= 0 && Array.isArray(result.artifacts) &&
    result.artifacts.length === Math.min(count, 1) && result.artifacts.every(entry => entry?.name === name), message);
  return result;
}
export function requireConfirmedAttempt() {
  requireThat(positiveId(env.ATTEMPT_ID) && existsSync(attemptFile()), attemptUnconfirmed);
}
function confirmAttempt() {
  requireConfirmedAttempt();
  const result = versionAttempts(runContext(false));
  const [entry] = result.artifacts;
  requireThat(result.total_count === 1 && String(entry?.id) === env.ATTEMPT_ID && entry.expired === false, attemptUnconfirmed);
  outputs({ attempt_id: env.ATTEMPT_ID });
}

function artifact(context, kind, optional = false) {
  const name = `macos-notary-${kind}-${context.runId}-${context.runAttempt}`;
  const result = githubJson('api', `repos/${context.repository}/actions/runs/${context.runId}/artifacts?name=${name}`);
  requireThat(Array.isArray(result?.artifacts) && result.total_count === result.artifacts.length && result.artifacts.length <= 1,
    'La búsqueda de artefactos no devolvió un resultado único.');
  const [entry] = result.artifacts;
  if (!entry && optional) return { id: '', digest: '' };
  requireThat(entry?.name === name && entry.expired === false && positiveId(entry.id) && /^sha256:[0-9a-f]{64}$/.test(entry.digest ?? ''),
    `No hay artifact vigente con ID y digest para ${name}.`);
  return { id: String(entry.id), digest: entry.digest.slice(7) };
}
export function optionalSubmission(value = env.SUBMISSION_ID) {
  if (!value) return '';
  requireThat(uuid(value), 'El UUID de notarización no es válido.');
  return value.toLowerCase();
}
function preflight() {
  const context = runContext(true);
  const requested = optionalSubmission();
  const { repository, runId, runAttempt } = context;
  const run = githubJson('api', `repos/${repository}/actions/runs/${runId}/attempts/${runAttempt}`);
  requireThat(String(run?.id) === runId && String(run.run_attempt) === runAttempt && run.status === 'completed' &&
    run.event === 'workflow_dispatch' && run.path === '.github/workflows/release.yml' && run.head_branch === 'main' &&
    run.repository?.full_name === repository && run.head_repository?.full_name === repository && gitSha(run.head_sha),
  'El run indicado no es un intento terminado de Release en main de este repositorio.');
  const checkpoint = artifact(context, 'checkpoint');
  const receipt = artifact(context, 'receipt', true);
  requireThat(receipt.id || requested, 'No hay recibo: localiza el UUID en diagnostics sin volver a enviar.');
  outputs({ source_sha: run.head_sha, checkpoint_id: checkpoint.id, checkpoint_digest: checkpoint.digest, receipt_id: receipt.id, receipt_digest: receipt.digest });
}

function toFile(file, tool, args) {
  const fd = openSync(file, 'wx', 0o600);
  try { command(tool, args, { fd, timeout: 300_000 }); }
  finally { closeSync(fd); }
}
async function restoreZip(repository, { id, digest }, zipKind, members) {
  requireThat(positiveId(id) && sha256(digest), 'El ID o digest del artefacto no es válido.');
  const zip = path.join(workDir(), `${zipKind}.zip`);
  toFile(zip, 'gh', ['api', `repos/${repository}/actions/artifacts/${id}/zip`]);
  const maxBytes = zipKind === 'checkpoint' ? MAX_DMG + 1024 * 1024 : 2 * MAX_JSON;
  requireThat(lstatSync(zip).size <= maxBytes && await fileDigest(zip) === digest, `El digest del ZIP del ${zipKind} no coincide.`);
  // Chequeo fatal del ZIP antes de abrirlo. Solo extrae a stdout los nombres
  // exactos; nunca aplica rutas ni enlaces del ZIP al sistema de archivos.
  const entries = command('unzip', ['-Z1', zip]).replace(/\r?\n$/, '').split(/\r?\n/);
  requireThat(entries.sort().join('\n') === Object.keys(members).sort().join('\n'), `Contenido no permitido en el ZIP del ${zipKind}.`);
  for (const [member, dest] of Object.entries(members)) toFile(dest, 'unzip', ['-p', zip, member]);
}
async function restore() {
  const context = runContext(true);
  const requested = optionalSubmission();
  const ref = checkpointRef();
  const { RECEIPT_ID: receiptId = '', RECEIPT_DIGEST: receiptDigest = '' } = env;
  requireThat(receiptId || (!receiptDigest && requested), 'No hay recibo: localiza el UUID en diagnostics sin volver a enviar.');
  requireThat(gitSha(env.SOURCE_SHA), 'No se ha validado el SHA del productor.');
  mkdirSync(workDir());
  mkdirSync(checkpointDir());
  await restoreZip(context.repository, { id: ref.checkpointId, digest: ref.checkpointDigest }, 'checkpoint', {
    'manifest.json': path.join(checkpointDir(), 'manifest.json'), [context.dmgName]: path.join(checkpointDir(), context.dmgName),
  });
  const { dmg, manifest } = await readCheckpoint(true);
  let submissionId = requested;
  if (receiptId) {
    await restoreZip(context.repository, { id: receiptId, digest: receiptDigest }, 'recibo', { 'receipt.json': receiptFile() });
    const receipt = metadata(receiptFile());
    requireThat(receipt && uuid(receipt.submissionId) &&
      Object.entries({ ...manifest, ...ref }).every(([key, value]) => receipt[key] === value),
    'El recibo no coincide con el checkpoint restaurado.');
    submissionId = receipt.submissionId.toLowerCase();
    requireThat(!requested || requested === submissionId, 'El UUID indicado no coincide con el recibo.');
  }
  outputs({ dmg, sha256: manifest.sha256, submission_id: submissionId });
}

function checkDraft(attach = false) {
  const { repository, version, dmgName } = releaseContext();
  requireThat(gitSha(env.SOURCE_SHA), 'No se ha validado el SHA del productor.');
  const tag = `v${version}`;
  const args = [tag, '--repo', repository];
  const draft = githubJson('release', 'view', ...args, '--json', 'id,tagName,isDraft,targetCommitish,assets');
  requireThat(draft?.isDraft === true && draft.tagName === tag && draft.targetCommitish === env.SOURCE_SHA &&
    /^[\w=-]+$/.test(draft.id ?? '') && (!attach || draft.id === env.RELEASE_ID) && Array.isArray(draft.assets) &&
    !draft.assets.some(asset => asset.name === dmgName),
  'Se requiere el mismo borrador de versión y commit, sin un DMG del mismo nombre.');
  if (attach) {
    const { DMG: dmg } = env;
    requireThat(dmg && path.isAbsolute(dmg) && path.basename(dmg) === dmgName && lstatSync(dmg).isFile(), 'No se encontró el DMG grapado.');
    command('gh', ['release', 'upload', tag, dmg, '--repo', repository], { timeout: 300_000 });
  } else {
    outputs({ release_id: draft.id });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    switch (process.argv[2]) {
      case 'stage': await stage(); break;
      case 'confirm-attempt': confirmAttempt(); break;
      case 'preflight': preflight(); break;
      case 'restore': await restore(); break;
      case 'draft': checkDraft(); break;
      case 'attach': checkDraft(true); break;
      default: throw new Error('Uso: macos-notary-checkpoint.mjs stage|confirm-attempt|preflight|restore|draft|attach');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
