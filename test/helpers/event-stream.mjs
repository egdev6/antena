// An SSE connection that stays open until the test closes it. Nobody may read a fetch body, but
// then the garbage collector can reclaim it, which closes the stream mid-test (#237).
export async function openEventStream(url) {
  const abort = new AbortController();
  const response = await fetch(url, { signal: abort.signal });
  const reader = response.body.getReader();
  const drained = (async () => { try { while (!(await reader.read()).done); } catch { /* aborted */ } })();
  return { response, close: async () => { abort.abort(); await drained; } };
}
