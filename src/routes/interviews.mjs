// Interview routes (/api/interviews*, #276). Same pattern as the rest of src/routes:
// registerInterviewRoutes(ctx) with route(method, pattern, fn); with :vars in the pattern,
// fn(vars, body, url, req); without vars, fn(body, null, url, req).
// Validation lives in src/interviews.mjs; here only the id is resolved.
import { httpError } from '../http-util.mjs';
import { INTERVIEW_LIMITS, validateInterview } from '../interviews.mjs';

/** decodeURIComponent that answers 400 for a malformed id (e.g. «%zz») instead of 500. */
function decodeId(raw) {
  try { return decodeURIComponent(raw); }
  catch { throw httpError(400, 'Id de entrevista no válido'); }
}

export function registerInterviewRoutes({ route, interviews }) {
  // Live control (#278). Own prefix: «live», «next»… are valid interview ids, so they cannot live
  // under /api/interviews/:id. GET returns the presenter view (private notes included).
  route('GET', '/api/interview-control', async () => interviews.control());
  route('POST', '/api/interview-control/next', async () => interviews.next());
  route('POST', '/api/interview-control/previous', async () => interviews.previous());
  route('POST', '/api/interview-control/goto', async (body = {}) => interviews.goto(body?.itemId));
  route('POST', '/api/interview-control/media', async (body = {}) => interviews.setMedia(body?.visible));
  route('POST', '/api/interview-control/hide', async () => interviews.hide());
  route('GET', '/api/interviews', async () => interviews.snapshot());
  route('POST', '/api/interviews', async body => interviews.create(body));
  // Import is strict: the pack must carry `version` and is stored as it came (ids are filled in if missing).
  route('POST', '/api/interviews/import', async body => interviews.import(body));
  // Format check for a draft, not an import preview or a storage/selection check.
  route('POST', '/api/interviews/validate', async body => {
    try {
      validateInterview(body);
      // The public draft limit applies to the submitted compact JSON in UTF-8.
      // Keep the separate legacy import and storage limits unchanged.
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > INTERVIEW_LIMITS.interviewBytes) {
        throw httpError(400, `Paquete de entrevista no válido: paquete: ocupa demasiado: como mucho ${INTERVIEW_LIMITS.interviewBytes} bytes`);
      }
    } catch (error) {
      if (error.status !== 400) throw error;
      return { ok: false, errores: [error.message] };
    }
    return { ok: true, errores: [] };
  });
  route('POST', '/api/interviews/select', async (body = {}) => interviews.select(String(body?.id ?? ''), body?.itemId));
  route('POST', '/api/interviews/stop', async () => interviews.stop());
  route('GET', '/api/interviews/:id', async ({ id }) => ({ interview: interviews.get(decodeId(id)) }));
  route('PUT', '/api/interviews/:id', async ({ id }, body) => interviews.update(decodeId(id), body));
  route('DELETE', '/api/interviews/:id', async ({ id }) => interviews.remove(decodeId(id)));
}
