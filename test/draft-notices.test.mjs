// #496: opening an editor registered its clean draft and told every subscriber that something had changed, which
// rendered the editor once more a moment later. Only what changes the pending edits is worth a notice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const { build } = await import('esbuild');
const react = `export const useEffect = () => {};
  export const useSyncExternalStore = (subscribe, get) => { globalThis.__draftNotices = { subscribe, get }; return get(); };`;
const { outputFiles: [{ text }] } = await build({
  entryPoints: [fileURLToPath(new URL('../app/src/lib/draft.ts', import.meta.url))], bundle: true, format: 'esm', write: false,
  plugins: [{ name: 'react-stub', setup(b) {
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: react }));
  } }],
});
const { dirtyKeys, isDirty, registerDraft, useDraftVersion } = await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'));

test('only drafts with pending edits notify when they come and go', () => {
  useDraftVersion();
  const { subscribe, get } = globalThis.__draftNotices;
  delete globalThis.__draftNotices;
  let notices = 0;
  const stop = subscribe(() => notices++), first = get();
  const source = (dirty, ...keys) => ({ dirty: () => dirty, keys: () => keys, prepareSave: () => null, discard: () => {} });
  const step = (expected, act) => { const before = notices, result = act(); assert.equal(notices - before, expected); return result; };

  step(0, step(0, () => registerDraft('clean', source(false))));
  assert.equal(get(), first, 'nobody renders again for a clean editor');

  const leave = step(1, () => registerDraft('editor', source(true, 'text')));
  assert.deepEqual([isDirty(), dirtyKeys()], [true, ['text']]);
  step(1, leave);
  assert.equal(isDirty(), false);

  const old = step(1, () => registerDraft('editor', source(true, 'css')));
  const last = step(1, () => registerDraft('editor', source(false)));
  assert.equal(isDirty(), false, 'a clean draft that takes the place of an edited one is a change');
  step(0, old);
  step(0, last);
  stop();
});
