import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';

const tracks = level => [{ id: 'mic', level, clipping: false }];
const frame = (at, level) => ({ at, data: { tracks: tracks(level) } });

function virtualClock() {
  let now = 0;
  const pending = new Set();
  return {
    now: () => now,
    timers: {
      setTimeout(run, delay) {
        const timer = { at: now + delay, run };
        pending.add(timer);
        return timer;
      },
      clearTimeout(timer) { pending.delete(timer); },
    },
    advanceTo(target) {
      for (;;) {
        const next = [...pending].filter(timer => timer.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        pending.delete(next);
        now = next.at;
        next.run();
      }
      now = target;
    },
  };
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'meter-throttle-'));
  const clock = virtualClock();
  let app;
  t.after(async () => {
    try {
      if (app) {
        await app.closeHttp();
        await app.drainAutoSession();
        await app.program.quiesceClose();
        app.program.dispose();
        await app.session.flush();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  app = await createApp({ dataDir: path.join(root, 'data'), mediaDir: path.join(root, 'media'),
    push: {}, log: () => {}, meterTimers: clock.timers });
  // Supply normalized meter events without opening an OBS WebSocket; config, demand and bus are real.
  t.mock.method(app.program, 'start', () => {});
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const select = async kind => {
    const response = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ program: { kind }, meld: { enabled: false } }) });
    assert.equal(response.status, 200);
    await response.json();
  };
  await select('obs');
  const obs = app.program.raw;
  // Meter demand is applied by the request and config handlers after their response may already
  // be on its way; wait for the real watchMeters(wanted) call instead of assuming it happened.
  const demand = new EventEmitter(), watchMeters = obs.watchMeters.bind(obs);
  obs.watchMeters = wanted => { const result = watchMeters(wanted); demand.emit('demand', wanted); return result; };
  const demandIs = wanted => new Promise(resolve => {
    const on = value => { if (value === wanted) { demand.off('demand', on); resolve(); } };
    demand.on('demand', on);
  });

  // Observe Bus writes at send time, even when the last HTTP watcher has disconnected.
  const frames = [], sink = new EventEmitter();
  sink.write = sse => {
    if (sse.startsWith('event: meters\n')) {
      frames.push({ at: clock.now(), data: JSON.parse(sse.split('\n')[1].slice('data: '.length)) });
    }
    return true;
  };
  app.bus.addClient(sink, 'dock-meters');
  t.after(() => sink.emit('close'));

  const watch = async () => {
    const requested = once(app.server, 'request'), abort = new AbortController(), wanted = demandIs(true);
    const response = await fetch(`${base}/api/stream?client=dock-meters`, { signal: abort.signal });
    const [, res] = await requested;
    assert.equal(response.status, 200);
    // Keep reading the body: an unread, unreferenced fetch body can be garbage-collected, which
    // closes the stream and silently drops the meter watcher mid-test (#237, seen in CI).
    const reader = response.body.getReader();
    const drained = (async () => { try { while (!(await reader.read()).done); } catch { /* aborted */ } })();
    await wanted;
    return async () => {
      const closed = once(res, 'close'), dropped = demandIs(false);
      abort.abort();
      await closed;
      await dropped;
      await drained;
    };
  };
  const choose = async kind => { const applied = demandIs(kind === 'obs'); await select(kind); await applied; };
  return { clock, frames, select: choose, watch, send: level => obs.emit('meters', tracks(level)) };
}

test('OBS meter throttle publishes six latest snapshots, exactly 100 ms apart in virtual time', async t => {
  const { clock, frames, watch, send } = await fixture(t);
  await watch();
  for (let i = 0; i < 12; i++) {
    // At a window boundary the due timer runs before the next input.
    clock.advanceTo(i * 50);
    send(i / 12);
  }
  clock.advanceTo(750);
  assert.deepEqual(frames, [frame(100, 1 / 12), frame(200, 3 / 12), frame(300, 5 / 12),
    frame(400, 7 / 12), frame(500, 9 / 12), frame(600, 11 / 12)]);
});

for (const [reason, leave] of [['the last watcher leaves', true], ['the app switches away from OBS', false]]) {
  test(`OBS meter throttle cancels a pending snapshot when ${reason}`, async t => {
    const { clock, frames, select, watch, send } = await fixture(t);
    let close = await watch();
    const suspend = () => leave ? close() : select('meld');
    const resume = async () => {
      if (leave) close = await watch();
      else await select('obs');
    };

    send(0.1);
    clock.advanceTo(25);
    await suspend();
    send(0.2); // An in-flight OBS event must be ignored.
    clock.advanceTo(125);
    assert.deepEqual(frames, [], 'no sends without OBS meter demand');

    await resume();
    send(0.3);
    clock.advanceTo(150);
    await suspend();
    send(0.4);
    // Resume before the old timer is due: its callback must not publish in the new window.
    clock.advanceTo(175);
    await resume();
    send(0.5);
    clock.advanceTo(274);
    assert.deepEqual(frames, [], 'the cancelled window cannot publish after resuming');
    clock.advanceTo(275);
    assert.deepEqual(frames, [frame(275, 0.5)]);
  });
}
