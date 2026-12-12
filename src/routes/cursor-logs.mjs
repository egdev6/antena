// Read-only access to the recorder's own JSONL files, not a general file server.
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { httpError } from '../http-util.mjs';

const ID = /^cursor-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.jsonl$/;
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);
const HEADER_MAX = 64 * 1024;
const PAGE_SIZE = 256;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const notFound = () => httpError(404, 'No existe ese registro de cursor');
const invalidId = () => httpError(400, 'Id de registro de cursor no válido');
const readError = () => httpError(500, 'No se pudo leer el registro de cursor');
const invalidHeader = () => httpError(422, 'El archivo no contiene una cabecera de cursor v1 válida');

async function ifPresent(operation) {
  try { return await operation(); }
  catch (error) {
    if (ABSENT.has(error?.code)) return null;
    throw readError();
  }
}
const info = file => ifPresent(() => lstat(file, { bigint: true }));
const regularLog = st => st?.isFile() && st.nlink === 1n;

async function checkHeader(file, size) {
  const buffer = Buffer.alloc(Math.min(size, HEADER_MAX));
  const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
  const end = buffer.subarray(0, bytesRead).indexOf(10);
  if (end < 0) throw invalidHeader();
  let header;
  try { header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, end))); }
  catch { throw invalidHeader(); }
  if (header?.type !== 'header' || header.version !== 1 || typeof header.start_utc !== 'string'
      || !Number.isFinite(Date.parse(header.start_utc)) || typeof header.host !== 'string'
      || !Array.isArray(header.monitors) || !header.monitors.length || !header.virtual_screen) throw invalidHeader();
}

export function registerCursorLogRoutes({ route, directory }) {
  async function currentDirectory() {
    const folder = directory();
    // lstat refuses a configured folder that is itself a symlink or junction.
    return folder && (await info(folder))?.isDirectory() ? folder : null;
  }

  route('GET', '/api/cursor-logs', async (_, __, url) => {
    const cursors = url.searchParams.getAll('after');
    const [after] = cursors;
    if (cursors.length > 1 || (after !== undefined && !ID.test(after))) {
      throw httpError(400, 'Cursor de listado de registros no válido');
    }
    const folder = await currentDirectory();
    const entries = folder ? await ifPresent(() => opendir(folder)) : null;
    if (!entries) return { logs: [] };

    // The directory arrives in arbitrary order. Keep only the smallest page plus
    // one lookahead instead of retaining all the filenames, even if all are logs.
    const ids = [];
    try {
      for await (const entry of entries) {
        const id = entry.name;
        if (!entry.isFile() || !ID.test(id) || id <= (after ?? '') || (ids.length > PAGE_SIZE && id >= ids.at(-1))) continue;
        if (!regularLog(await info(path.join(folder, id)))) continue;
        const index = ids.findIndex(later => id < later);
        if (index < 0) ids.push(id);
        else ids.splice(index, 0, id);
        if (ids.length > PAGE_SIZE + 1) ids.pop();
      }
    } catch { throw readError(); }
    const more = ids.length > PAGE_SIZE;
    if (more) ids.pop();
    return { logs: ids.map(id => ({ id })), ...(more ? { next: ids.at(-1) } : {}) };
  });

  // Invoked after the same HTTP admission checks as the JSON route above.
  return { async download(rawId, res) {
    let id;
    try { id = decodeURIComponent(rawId); } catch { throw invalidId(); }
    if (!ID.test(id)) throw invalidId();
    const folder = await currentDirectory();
    if (!folder) throw notFound();
    const filename = path.join(folder, id);
    const before = await info(filename);
    if (!regularLog(before)) throw notFound();
    const file = await ifPresent(() => open(filename, READ_FLAGS));
    if (!file) throw notFound();
    try {
      const st = await file.stat({ bigint: true });
      // Check the open descriptor as well, including on Windows (no O_NOFOLLOW).
      if (!regularLog(st) || st.dev !== before.dev || st.ino !== before.ino) throw notFound();
      const size = Number(st.size);
      await checkHeader(file, size);
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Length': size,
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      });
      // The active recorder may append. Send only the bytes present when we opened it.
      await pipeline(file.createReadStream({ start: 0, end: size - 1 }), res);
    } catch (error) { throw error?.status ? error : readError(); }
    finally { await file.close(); }
  } };
}
