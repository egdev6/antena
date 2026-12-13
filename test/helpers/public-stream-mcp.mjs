import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export const call = (name, args = {}) => ({ method: 'tools/call', params: { name, arguments: args } });
export const toolResult = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
export const toolError = message => ({ ...toolResult(`Error: ${message}`), isError: true });

export async function mcp(base, messages) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../src/mcp.mjs', import.meta.url))], {
    env: { ...process.env, ANTENA_URL: base, ANTENA_NO_EMBED: '1' }, timeout: 10000,
  });
  const closed = once(child, 'close');
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.end(messages.map((message, id) => JSON.stringify({ jsonrpc: '2.0', id, ...message })).join('\n') + '\n');
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal(stderr, '');
  const replies = stdout.trim().split('\n').map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  assert.deepEqual(replies.map(({ jsonrpc, id }) => [jsonrpc, id]), messages.map((_, id) => ['2.0', id]));
  return replies.map(reply => reply.result ?? { error: reply.error });
}
