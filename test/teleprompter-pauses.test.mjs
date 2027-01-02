// Timed pauses: [CALLA 2,4 s: suena el timbre] stops the text, counts down and goes on by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Teleprompter, compile, tokenize, DEFAULT_TELEPROMPTER } from '../src/teleprompter.mjs';

/** 60 words a minute, so each word takes one second; no start countdown unless asked. */
function setup(texts, settings = {}) {
  let now = 1_000_000;
  const timers = new Set();
  const store = { config: { teleprompter: { ...structuredClone(DEFAULT_TELEPROMPTER), wpm: 60, countdownSec: 0, activeId: 'g', ...settings,
    scripts: [{ id: 'g', title: 'G', blocks: texts.map((text, i) => ({ id: 'b' + i, title: 'B' + i, text })) }] } }, save() {} };
  const tp = new Teleprompter({ store, now: () => now,
    setTimeout: (fn, ms) => { const timer = { at: now + ms, fn }; timers.add(timer); return timer; }, clearTimeout: timer => timers.delete(timer) });
  const start = now, log = [];
  const note = s => log.push([now - start, s.playback.position, s.playback.pause ? (s.playback.pause.held ? 'held' : 'pause ' + s.playback.pause.index) : s.playback.playing ? 'run' : 'stop']);
  tp.on('change', note);
  return { tp, log, get now() { return now - start; },
    advance(ms, late = false) {
      const target = now + ms;
      if (late) now = target;
      for (;;) {
        const due = [...timers].filter(x => x.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due); now = Math.max(now, due.at); due.fn();
      }
      now = target;
    },
    at: () => tp.snapshot().playback };
}

test('a duration makes the note a pause; without one it stays a plain note', () => {
  const { tokens } = tokenize('uno [CALLA 2,4 s: suena el timbre] dos [calla 1 segundo] tres [CALLA: espera] [CALLA dos segundos] [CALLA 0 s] [CALLA 601 s] [Nota CALLA 2 s]');
  assert.deepEqual(tokens.filter(t => t.note), [
    { note: 'CALLA 2,4 s: suena el timbre', at: 1, ms: 2400, text: 'suena el timbre' },
    { note: 'calla 1 segundo', at: 2, ms: 1000, text: '' },
    { note: 'CALLA: espera', at: 3 }, { note: 'CALLA dos segundos', at: 3 }, { note: 'CALLA 0 s', at: 3 }, { note: 'CALLA 601 s', at: 3 }, { note: 'Nota CALLA 2 s', at: 3 },
  ]);
  const timed = compile({ id: 'g', blocks: [{ id: 'a', text: 'uno [CALLA 2.5s: x] dos [nota]' }, { id: 'b', text: '[CALLA 1 s] tres' }] });
  assert.deepEqual(timed.pauses, [{ at: 1, ms: 2500, text: 'x', block: 0 }, { at: 2, ms: 1000, text: '', block: 1 }]);
  assert.deepEqual([timed.total, timed.notes], [3, [2]], 'a pause is not a word and not one of the manual stops');
});

test('a script without timed notes keeps its exact snapshot', () => {
  const f = setup(['uno [nota] dos'], { pauseAtNotes: true });
  assert.equal(Object.hasOwn(f.tp.snapshot().script, 'pauses'), false);
  assert.deepEqual(Object.keys(f.at()), ['playing', 'anchorWord', 'anchorAt', 'position', 'block', 'serverNow']);
});

test('the text stops, waits its time and goes on by itself, with pauseAtNotes off', () => {
  const f = setup(['uno dos [CALLA 2,4 s: suena el timbre] tres cuatro']);
  f.tp.control('play');
  f.advance(2000);
  const { pause, ...playback } = f.at();
  assert.deepEqual([pause.index, pause.held, pause.endsAt - pause.startedAt], [0, false, 2400]);
  assert.deepEqual([playback.playing, playback.position, playback.nextPause], [true, 2, null]);
  f.advance(2399);
  assert.equal(f.at().position, 2, 'still waiting');
  f.advance(1);
  assert.equal(f.at().pause, undefined);
  f.advance(1000);
  assert.equal(f.at().position, 3, 'not repeated once it ends');
  f.advance(5000);
  assert.deepEqual(f.log, [[0, 0, 'run'], [2000, 2, 'pause 0'], [4400, 2, 'run'], [6400, 4, 'stop']]);
});

test('a late timer neither skips the pause nor stretches it', () => {
  const f = setup(['uno dos [CALLA 2 s] tres cuatro cinco']);
  f.tp.control('play');
  f.advance(2500, true);
  assert.deepEqual([f.at().position, f.at().pause.endsAt - f.at().serverNow], [2, 1500]);
  f.advance(1500);
  f.advance(1000);
  assert.equal(f.at().position, 3);
});

test('the usual button: the first press holds the pause, the next one goes on at once', () => {
  const f = setup(['uno [CALLA 2 s] dos tres'], { countdownSec: 3 });
  f.tp.control('play');
  f.advance(4500);                       // 3 s of start countdown, one word and half a second of pause
  f.tp.control('play');                  // not the button: already playing
  assert.equal(f.at().pause.held, false);
  f.tp.control('toggle');
  f.advance(60_000);
  assert.deepEqual([f.at().playing, f.at().position, f.at().pause.held], [false, 1, true]);
  f.tp.control('pause');
  assert.equal(f.at().pause.held, true, 'stopping it again changes nothing');
  f.tp.control('toggle');
  assert.deepEqual([f.at().pause, f.at().anchorAt - f.at().serverNow], [undefined, 0], 'no start countdown');
  f.advance(1000);
  assert.equal(f.at().position, 2);
  f.tp.control('toggle'); f.tp.control('toggle');
  assert.equal(f.at().anchorAt - f.at().serverNow, 3000, 'outside a pause the start countdown is still 3 s');
});

test('at the start of a block the pause runs however it is entered, and only once', () => {
  for (const [name, from, enter] of [
    ['running into it', 0, () => {}], ['next', 0, f => f.tp.control('next')], ['prev', 2, f => f.tp.control('prev')],
    ['go to', 2, f => f.tp.control('block', 'b1')], ['repeat', 1, f => f.tp.control('block', 1)], ['seek', 0, f => f.tp.control('seek', 2)],
  ]) {
    const f = setup(['uno dos', '[CALLA 2 s: timbre] tres cuatro', 'cinco seis']);
    f.tp.control('block', from);
    f.tp.control('play');
    if (from === 1) f.advance(3000);     // its first pause, and one word
    enter(f);
    if (!from && name.startsWith('running')) f.advance(2000);
    assert.deepEqual([f.at().position, f.at().block, f.at().pause?.index], [2, 1, 0], name);
    f.advance(2000);
    assert.equal(f.at().pause, undefined, name);
    f.advance(1000);
    assert.equal(f.at().position, 3, `${name}: not repeated`);
  }
});

test('entering while stopped: the start countdown comes first, then the pause', () => {
  const f = setup(['uno', '[CALLA 2 s] dos tres'], { countdownSec: 3 });
  f.tp.control('next');
  assert.deepEqual([f.at().playing, f.at().pause, f.at().nextPause], [false, undefined, 0]);
  f.tp.control('play');
  f.advance(2999); assert.equal(f.at().pause, undefined);
  f.advance(1); assert.equal(f.at().pause.index, 0);
  f.advance(3000); assert.equal(f.at().position, 2);
});

test('a pause that closes a block belongs to it, and the next block does not inherit it', () => {
  const f = setup(['uno dos [CALLA 2 s]', 'tres cuatro', 'cinco']);
  f.tp.control('play');
  f.advance(2000);
  assert.deepEqual([f.at().position, f.at().block, f.at().pause.index], [2, 0, 0]);
  f.tp.control('next');
  assert.deepEqual([f.at().position, f.at().block, f.at().pause], [2, 1, undefined], 'next leaves the pause behind');
  f.tp.control('block', 1);
  assert.equal(f.at().pause, undefined);
  f.tp.control('block', 0); f.advance(4000);
  assert.deepEqual([f.at().position, f.at().block], [2, 1], 'the next block starts when the pause ends');
});

test('several notes on the same word run in order, also with pauseAtNotes', () => {
  const two = setup(['uno [CALLA 1 s: a] [GESTO: x] [CALLA 2 s: b] dos tres']);
  two.tp.control('play'); two.advance(10_000);
  assert.deepEqual(two.log, [[0, 0, 'run'], [1000, 1, 'pause 0'], [2000, 1, 'run'], [2000, 1, 'pause 1'], [4000, 1, 'run'], [6000, 3, 'stop']]);

  const mixed = setup(['uno [VOZ: x] [CALLA 1 s] dos [CALLA 1 s] [GESTO: y] tres'], { pauseAtNotes: true });
  mixed.tp.control('play'); mixed.advance(5000);
  assert.deepEqual(mixed.log, [[0, 0, 'run'], [1000, 1, 'stop']], 'the plain note still waits for the button');
  mixed.tp.control('play'); mixed.advance(5000);
  assert.deepEqual(mixed.log.slice(2), [[5000, 1, 'pause 0'], [6000, 1, 'run'], [7000, 2, 'pause 1'], [8000, 2, 'run'], [8000, 2, 'stop']]);
  mixed.tp.control('play'); mixed.advance(5000);
  assert.deepEqual(mixed.at().position, 3);
});

test('a pause after the last word runs before the end', () => {
  const f = setup(['uno [CALLA 2 s]']);
  f.tp.control('play'); f.advance(1500);
  assert.deepEqual([f.at().playing, f.at().position, f.at().pause.index], [true, 1, 0]);
  f.tp.control('toggle'); f.tp.control('toggle'); f.advance(0);
  assert.deepEqual([f.at().playing, f.at().position], [false, 1], 'going on finishes, it does not start over');
});

test('settings and edits during a pause keep it, unless the edit removes it', () => {
  const f = setup(['uno [CALLA 4 s: a] dos tres', 'otro']);
  f.tp.control('play'); f.advance(2000);
  f.tp.settings({ wpm: 120, mirror: true });
  const { endsAt } = f.at().pause;
  const edit = text => f.tp.updateScript('g', { blocks: [{ id: 'b0', title: 'B0', text }] });
  edit('uno [CALLA 4 s: a] dos tres cuatro');
  assert.equal(f.at().pause.endsAt, endsAt);
  f.advance(3000); assert.equal(f.at().pause, undefined);
  edit('uno [CALLA 4 s: a] dos tres');
  assert.equal(f.at().pause, undefined, 'a finished pause does not come back');
  f.tp.control('reset'); f.tp.control('play'); f.advance(1000);
  assert.equal(f.at().pause.index, 0);
  edit('uno dos tres');
  assert.deepEqual([f.at().playing, f.at().pause], [true, undefined]);
});

test('replacing the script through the configuration during a pause does not break the playback', () => {
  const f = setup(['uno [CALLA 4 s: a] dos tres']);
  f.tp.control('play'); f.advance(1500);
  f.tp.store.config.teleprompter.scripts = [{ id: 'g', title: 'G', blocks: [{ id: 'z', title: 'Z', text: 'uno dos' }] }];
  f.tp.settings({ line: false });
  assert.equal(f.at().pause.index, 0);
  f.advance(10_000);
  assert.deepEqual([f.at().playing, f.at().position], [false, 2]);
});

test('a plain note right after a pause still stops, even if the timer wakes up late or the title is edited', () => {
  const late = setup(['a [CALLA 2 s] [note] b'], { pauseAtNotes: true });
  late.tp.control('play'); late.advance(1200); late.advance(1810, true);
  assert.deepEqual([late.at().playing, late.at().position], [false, 1]);

  const edited = setup(['a [CALLA 2 s] [note] b'], { pauseAtNotes: true });
  edited.tp.control('play'); edited.advance(1500);
  edited.tp.updateScript('g', { title: 'Z' });
  edited.advance(1600);
  assert.deepEqual([edited.at().playing, edited.at().position], [false, 1]);
  edited.tp.updateScript('g', { title: 'Y' });
  edited.tp.control('play'); edited.advance(1000);
  assert.equal(edited.at().position, 2, 'the note already waited for is not repeated');
});

test('a block, or a whole script, that is only a pause can be entered and played', () => {
  const last = setup(['a', '[CALLA 2 s]']);
  last.tp.control('block', 1); last.tp.control('play');
  assert.equal(last.at().pause?.index, 0);
  last.advance(2000);
  assert.deepEqual([last.at().playing, last.at().position], [false, 1]);
  last.tp.control('play');
  assert.deepEqual([last.at().playing, last.at().position, last.at().pause], [true, 0, undefined], 'once finished it starts over');

  const only = setup(['[CALLA 2 s]']);
  for (let i = 0; i < 2; i++) { only.tp.control('play'); assert.equal(only.at().pause?.index, 0); only.advance(2000); assert.equal(only.at().playing, false); }
});

test('next leaves the pause that closes the script', () => {
  const f = setup(['a [CALLA 5 s]']);
  f.tp.control('play'); f.advance(2000); f.tp.control('next'); f.advance(1);
  assert.deepEqual([f.at().playing, f.at().pause], [false, undefined]);
});

test('removing an earlier pause on the same word keeps the running one', () => {
  const f = setup(['a [CALLA 1 s: X] [CALLA 3 s: Y] b']);
  f.tp.control('play'); f.advance(2500);
  const { endsAt } = f.at().pause;
  f.tp.updateScript('g', { blocks: [{ id: 'b0', title: 'B0', text: 'a [CALLA 3 s: Y] b' }] });
  assert.deepEqual([f.at().pause?.endsAt, f.at().pause?.index], [endsAt, 0]);
  f.advance(3500);
  assert.equal(f.at().position, 2);
});

test('the start of the script includes a first block that is only a pause', () => {
  const f = setup(['x']);
  f.tp.createScript({ title: 'N', blocks: [{ title: 'A', text: '[CALLA 2 s]' }, { title: 'B', text: 'uno' }] });
  f.tp.control('play');
  assert.deepEqual([f.at().pause?.index, f.at().block], [0, 0]);
  f.advance(3000);
  assert.deepEqual([f.at().playing, f.at().position], [false, 1]);
  f.tp.control('play');
  assert.equal(f.at().pause?.index, 0, 'and when it starts over');
  const empty = setup(['[CALLA 1 s]', '']);
  empty.tp.control('block', 1); empty.tp.control('play');
  assert.equal(empty.at().pause?.index, 0);
});

test('an edit on the same word matches each pause with itself, not with its position in the list', () => {
  const twins = setup(['a [CALLA 1 s] [CALLA 1 s] b']);
  twins.tp.control('play'); twins.advance(2500);
  twins.tp.updateScript('g', { title: 'Z' });
  assert.equal(twins.at().pause.index, 1, 'the second of two identical pauses');
  twins.advance(1500);
  assert.equal(twins.at().position, 2);

  const removed = setup(['a [CALLA 2 s: X] [CALLA 3 s: Y] b']);
  removed.tp.control('play'); removed.advance(1500);
  removed.tp.updateScript('g', { blocks: [{ id: 'b0', title: 'B0', text: 'a [CALLA 3 s: Y] b' }] });
  assert.deepEqual([removed.at().pause?.index, removed.at().pause?.endsAt - removed.at().serverNow], [0, 3000], 'the next one still runs');
});

test('a free slot stops with no limit and the usual button goes on at once', () => {
  const { tokens } = tokenize('a [LIBRE: cuenta la feria] b [libre:x] [LIBRE] [LIBRE: ] [LIBRES: y]');
  assert.deepEqual(tokens.filter(t => t.note), [
    { note: 'LIBRE: cuenta la feria', at: 1, free: true, text: 'cuenta la feria' }, { note: 'libre:x', at: 2, free: true, text: 'x' },
    { note: 'LIBRE', at: 2 }, { note: 'LIBRE:', at: 2 }, { note: 'LIBRES: y', at: 2 },
  ]);
  const f = setup(['uno [LIBRE: cuenta la feria] dos tres'], { countdownSec: 3 });
  assert.deepEqual([f.tp.script().pauses, f.tp.script().notes, f.tp.script().total], [[{ at: 1, ms: null, text: 'cuenta la feria', block: 0, free: true }], [], 3]);
  f.tp.control('play'); f.advance(4000);
  const { pause, playing, position } = f.at();
  assert.deepEqual([playing, position, pause], [false, 1, { index: 0, startedAt: pause.startedAt, endsAt: null, held: true, free: true }]);
  f.advance(3_600_000);
  f.tp.control('pause');
  assert.equal(f.at().pause.startedAt, pause.startedAt, 'an hour later it is still waiting');
  f.tp.control('toggle');
  assert.deepEqual([f.at().playing, f.at().pause, f.at().anchorAt - f.at().serverNow], [true, undefined, 0]);
  f.advance(1000);
  assert.equal(f.at().position, 2);
});

test('free slots follow the rules of pauses: block start, closing a block, order, navigation and edits', () => {
  const f = setup(['uno [CALLA 1 s] [LIBRE: a]', '[LIBRE: b] dos', 'tres']);
  f.tp.control('play'); f.advance(5000);
  assert.deepEqual([f.at().pause.index, f.at().block], [1, 0], 'after the timed pause, still in its block');
  f.tp.control('toggle');
  assert.deepEqual([f.at().pause?.index, f.at().block], [2, 1], 'the next one opens its own block');
  f.tp.updateScript('g', { title: 'Z' });
  assert.equal(f.at().pause.index, 2);
  f.tp.control('next');
  assert.deepEqual([f.at().block, f.at().playing, f.at().pause], [2, false, undefined]);
  f.tp.control('block', 'b1'); f.tp.control('play');
  assert.equal(f.at().pause.index, 2, 'entered again');
});

test('a gaze, a gesture or a pause can carry a box in the video; wrong numbers are left out', () => {
  const of = text => tokenize(text).tokens.filter(t => t.note).map(({ note, at, ...rest }) => rest);
  assert.deepEqual(of('[MIRA: izquierda, la tetera | 72 38 19 61] [CALLA 3 s: suena la radio | 72 38,5 19 61] [mira: arriba|0 0 100 20.5] [CALLA 2 s | 5 5 10 10]'), [
    { box: [72, 38, 19, 61] }, { ms: 3000, text: 'suena la radio', box: [72, 38.5, 19, 61] }, { box: [0, 0, 100, 20.5] }, { ms: 2000, text: '', box: [5, 5, 10, 10] },
  ]);
  for (const bad of ['72 38 19', '72 38 19 61 5', '72 38 -19 61', '72 38 0 61', '72 38 40 61', '72 50 19 61', '101 0 1 1', '100 0 0.01 10', '72, 38, 19, 61 %', '1 1.1.1 1 1']) {
    assert.deepEqual(of(`[MIRA: izquierda | ${bad}] [CALLA 1 s: x | ${bad}]`), [{}, { ms: 1000, text: 'x' }], `«${bad}»`);
  }
  assert.deepEqual(of('[GESTO: palma | 53 38 26 38] [GESTO: palma]'), [{ box: [53, 38, 26, 38] }, {}]);
  assert.deepEqual(of('[VOZ: baja | 1 1 1 1] [nota | 1 1 1 1] [LIBRE: a | b]'), [{}, {}, { free: true, text: 'a | b' }], 'nothing else has one');
  assert.deepEqual(of('[LIBRE: la feria | 72 37 23 63]'), [{ free: true, text: 'la feria' }], 'the numbers are never read');
  // a bar followed by words is ordinary text, as it always was
  assert.deepEqual(of('[CALLA 2 s | esperar señal] [CALLA 2 s: A | B] [CALLA 1 s: x |] [CALLA 1 s: x | 7] [CALLA 1 s: x | 1e1 1 1 1] [MIRA: izquierda | reloj]'),
    [{}, { ms: 2000, text: 'A | B' }, { ms: 1000, text: 'x |' }, { ms: 1000, text: 'x | 7' }, { ms: 1000, text: 'x | 1e1 1 1 1' }, {}]);
  const t0 = performance.now();
  tokenize(`[MIRA: a${' '.repeat(19900)}b] [MIRA: a |${' '.repeat(9900)}1${' '.repeat(9900)}b]`);
  assert.ok(performance.now() - t0 < 100, 'a very long note is read at once');
});
