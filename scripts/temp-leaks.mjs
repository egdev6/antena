#!/usr/bin/env node
// #237: «Una suite completa no deja directorios temporales propios».
// Runs each given test file in its own `node --test` process with a fresh, empty TMPDIR and
// reports what the run left behind, grouped by name prefix. Exit 0 = nothing left, 1 = leftovers,
// 2 = usage error. Never touches the real temp directory: every run gets its own scratch dir,
// removed afterwards. Usage:
//   node scripts/temp-leaks.mjs [--concurrency=2] [--keep] test/a.test.mjs test/b.test.mjs ...
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** «held-case-AbC123» → «held-case»: drops the random suffix mkdtemp adds. */
export function prefixOf(name) {
  return name.replace(/[-_.]?[A-Za-z0-9]{6}$/, '') || name;
}

/** Leftover entries of one run, grouped: { 'held-case': 3, ... } */
export function groupLeftovers(names) {
  const out = {};
  for (const name of names) { const p = prefixOf(name); out[p] = (out[p] || 0) + 1; }
  return out;
}

function runFile(file, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=dot', file], { env, stdio: ['ignore', 'ignore', 'pipe'], shell: false, windowsHide: true });
    let stderr = '';
    child.stderr.on('data', d => { if (stderr.length < 4000) stderr += d; });
    child.on('close', code => resolve({ code, stderr }));
  });
}

export async function checkFile(file, { keep = false } = {}) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'antena-temp-leaks-'));
  try {
    // NODE_TEST_CONTEXT would make the child report to an outer test runner instead of running.
    const { NODE_TEST_CONTEXT, ...base } = process.env;
    const env = { ...base, TMPDIR: scratch, TEMP: scratch, TMP: scratch };
    const { code } = await runFile(file, env);
    const left = await readdir(scratch);
    return { file, exit: code, leftovers: groupLeftovers(left), count: left.length, scratch: keep ? scratch : undefined };
  } finally {
    if (!keep) await rm(scratch, { recursive: true, force: true });
  }
}

export async function checkFiles(files, { concurrency = 2, keep = false } = {}) {
  const results = new Array(files.length);
  let next = 0;
  const worker = async () => { while (next < files.length) { const i = next++; results[i] = await checkFile(files[i], { keep }); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, files.length)) }, worker));
  return results;
}

async function main(argv) {
  const opts = { concurrency: 2, keep: false };
  const files = [];
  for (const arg of argv) {
    if (arg.startsWith('--concurrency=')) opts.concurrency = Number(arg.slice(14));
    else if (arg === '--keep') opts.keep = true;
    else files.push(arg);
  }
  if (!files.length || !(opts.concurrency >= 1)) {
    process.stderr.write('usage: node scripts/temp-leaks.mjs [--concurrency=2] [--keep] <test files...>\n');
    return 2;
  }
  const results = await checkFiles(files, opts);
  let leaking = 0;
  for (const r of results) {
    if (!r.count) continue;
    leaking++;
    const groups = Object.entries(r.leftovers).map(([p, n]) => `${p} ×${n}`).join(', ');
    process.stdout.write(`LEAK ${r.file}: ${groups}${r.scratch ? ` (kept in ${r.scratch})` : ''}\n`);
  }
  const failed = results.filter(r => r.exit !== 0).map(r => r.file);
  if (failed.length) process.stdout.write(`note: test failures in ${failed.join(', ')} (leftovers still reported)\n`);
  process.stdout.write(`${results.length} files, ${leaking} leaving temp entries behind\n`);
  return leaking ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('temp-leaks.mjs')) {
  process.exitCode = await main(process.argv.slice(2));
}
