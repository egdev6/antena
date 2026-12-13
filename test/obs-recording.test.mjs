import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { fakeObs } from './helpers/fake-obs.mjs';
import { recordingClock } from './helpers/fake-meld-recording.mjs';

const STREAM_START_TIMEOUT = 'El directo no se confirmó a tiempo: no se inició la grabación. Comprueba la grabación.';
const STREAM_START_UNCERTAIN = 'No se pudo comprobar el estado del directo: no se inició la grabación. Comprueba la grabación.';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) {
  const deadline = Date.now() + 6000;
  while (!(await check())) { assert.ok(Date.now() < deadline, label); await delay(10); }
}
async function fixture(t, { recordOnStart = true, waitReady = true, delayStatus = 0, ...options } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'obs-recording-'));
  const fake = fakeObs(options), sockets = new Set(), clock = recordingClock();
  const schedule = t.mock.method(clock.timers, 'setTimeout').mock;
  const expireBy = elapsed => schedule.calls.at(-1)?.arguments[1] <= elapsed ? clock.expire() : 0;
  fake.server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  let app;
  t.after(async () => {
    if (app) {
      await app.drainAutoSession(); await app.session.flush();
      await app.program.quiesceClose(); app.program.dispose(); await app.closeHttp();
    }
    await fake.close(); await rm(root, { recursive: true, force: true });
  });
  await listen(fake.server);
  if (delayStatus) fake.delayRequest('GetRecordStatus', delayStatus);
  app = await createApp({ dataDir: path.join(root, 'data'), mediaDir: path.join(root, 'media'), push: {}, log: () => {},
    recordingTimers: clock.timers });
  await listen(app.server);
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const api = async (method, url, body) => {
    const response = await fetch(base + url, { method, headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return { status: response.status, body: await response.json() };
  };
  const status = async () => (await api('GET', '/api/status')).body.meld;
  const calls = () => fake.requests.filter(r => /^(Start|Stop|Toggle)(Stream|Record)$/.test(r.requestType)).map(r => r.requestType);
  const stream = action => api('POST', '/api/program/stream', action === 'start' ? { action, record: true } : { action });
  const command = (command, route = '/api/meld/command') => api('POST', route, { command });
  const sync = async () => {
    // Barrera pública en el mismo WebSocket para comprobar qué órdenes llegaron.
    assert.deepEqual(await api('POST', '/api/program/scene', { scene: 'Camera' }), { status: 200, body: { scene: 'Camera' } });
  };
  const recordEvent = async (state, active, outputPath = null) => {
    fake.emit('RecordStateChanged', { outputActive: active, outputState: `OBS_WEBSOCKET_OUTPUT_${state}`, outputPath });
    await sync();
  };
  assert.equal((await api('PUT', '/api/config', { program: { kind: 'obs' },
    obs: { url: `ws://127.0.0.1:${fake.server.address().port}` }, meld: { autoSession: false, recordOnStart } })).status, 200);
  if (waitReady) await until(async () => (await status()).state === 'conectado', 'OBS ready');
  return { app, fake, api, status, calls, stream, command, sync, recordEvent, expireBy,
    drop: () => { for (const socket of sockets) socket.destroy(); } };
}
const ok = { status: 200, body: { ok: true } };
const started = { status: 200, body: { requested: 'start', streaming: false } };
const stopped = { status: 200, body: { requested: 'stop', streaming: true } };
async function startOwned(f) {
  assert.deepEqual(await f.stream('start'), started);
  await until(async () => (await f.status()).recording && f.calls().includes('StartRecord'), 'owned recording');
}

test('public command aliases map start, stop and toggle to OBS; rejections do not change the output', async t => {
  const f = await fixture(t, { recordOnStart: false });
  for (const [command, route, recording] of [
    ['meld.startRecordingAction', '/api/meld/command', true],
    ['meld.stopRecordingAction', '/api/program/command', false],
    ['meld.toggleRecordingAction', '/api/meld/command', true],
    ['meld.toggleRecordingAction', '/api/program/command', false],
  ]) {
    assert.deepEqual(await f.command(command, route), ok);
    assert.deepEqual([(await f.status()).recording, (await f.status()).recordingKnown], [recording, true]);
  }
  const before = await f.api('GET', '/api/program');
  assert.deepEqual(await f.command('meld.stopRecordingAction'), { status: 500, body: { error: 'OBS rechazó la petición «StopRecord».' } });
  assert.deepEqual(await f.api('GET', '/api/program'), before);
  assert.deepEqual(await f.command('meld.startRecordingAction'), ok);
  const active = await f.api('GET', '/api/program');
  assert.deepEqual(await f.command('meld.startRecordingAction'), { status: 500, body: { error: 'OBS rechazó la petición «StartRecord».' } });
  assert.deepEqual(await f.api('GET', '/api/program'), active);
  assert.deepEqual(f.calls(), ['StartRecord', 'StopRecord', 'ToggleRecord', 'ToggleRecord', 'StopRecord', 'StartRecord', 'StartRecord']);
  assert.ok(f.fake.requests.filter(r => /^(Start|Stop|Toggle)Record$/.test(r.requestType)).every(r => Object.keys(r.requestData).length === 0));
  assert.equal(JSON.stringify(active).includes('/fake-recording.mkv'), false);
});

test('record state transitions preserve confirmed booleans; pause still means an active recording', async t => {
  const f = await fixture(t, { recordOnStart: false });
  for (const [event, active, expected] of [
    ['STARTING', false, false], ['STARTED', true, true], ['STARTING', false, true],
    ['PAUSED', false, true], ['RESUMED', true, true], ['STOPPING', false, true],
    ['STOPPED', false, false], ['STOPPING', false, false], ['FUTURE_STATE', false, false],
  ]) {
    await f.recordEvent(event, active, event === 'STOPPED' ? '/fake-recording.mkv' : null);
    const status = await f.status();
    assert.deepEqual([status.state, status.recording, status.recordingKnown], ['conectado', expected, true], event);
    assert.equal(JSON.stringify(await f.api('GET', '/api/program')).includes('/fake-recording.mkv'), false);
  }
});

test('S9: la grabación de vídeo en OBS usa StartRecord y StopRecord, nunca StartStream', async t => {
  const f = await fixture(t, { deferRecordConfirmation: true });
  const endpoint = '/api/program/video-recording', takes = '/api/teleprompter/takes';
  const timeline = await f.api('GET', '/api/timeline/v1');
  assert.deepEqual(await f.api('POST', endpoint, { action: 'start' }), { status: 200, body: { requested: 'start', recording: false } });
  assert.deepEqual(f.calls(), ['StartRecord']);
  assert.deepEqual(await f.api('GET', takes), { status: 200, body: { takes: [] } });
  f.fake.confirmRecord();
  await until(async () => (await f.status()).recording, 'confirmed video start');
  const list = await f.api('GET', takes);
  assert.equal(list.status, 200);
  assert.equal(list.body.takes.length, 1);
  assert.equal(list.body.takes[0].endedAt, null);
  assert.deepEqual(await f.api('POST', endpoint, { action: 'stop' }), { status: 200, body: { requested: 'stop', recording: true } });
  assert.deepEqual(f.calls(), ['StartRecord', 'StopRecord']);
  f.fake.confirmRecord();
  await until(async () => !(await f.status()).recording, 'confirmed video stop');
  assert.ok((await f.api('GET', takes)).body.takes[0].endedAt >= list.body.takes[0].startedAt);
  assert.equal((await f.status()).streaming, false);
  assert.deepEqual(await f.api('GET', '/api/timeline/v1'), timeline);
});

test('S4: a bare start goes live without auto-recording in OBS', async t => {
  const f = await fixture(t, { deferStreamConfirmation: true });
  assert.deepEqual(await f.api('POST', '/api/program/stream', { action: 'start' }), started);
  assert.deepEqual(f.calls(), ['StartStream']);
  f.fake.confirmStream();
  await until(async () => (await f.status()).streaming, 'confirmed stream');
  await f.sync();
  assert.deepEqual(f.calls(), ['StartStream']);
  f.expireBy(120_000);
  const status = await f.status();
  assert.deepEqual([status.streaming, status.recording, status.recordingKnown, status.recordingWarning], [true, false, true, null]);
});

test('record-on-start waits for delayed OBS confirmation, then stops only the owned recording', async t => {
  const f = await fixture(t, { deferStreamConfirmation: true, deferRecordConfirmation: true });
  assert.deepEqual(await f.stream('start'), started);
  f.expireBy(60_000);
  assert.deepEqual(f.calls(), ['StartStream']);
  const pending = await f.status();
  assert.deepEqual([pending.streaming, pending.recording, pending.recordingWarning], [false, false, null]);
  f.fake.confirmStream();
  await until(async () => (await f.status()).streaming, 'confirmed stream');
  await f.sync();
  assert.deepEqual(f.calls(), ['StartStream', 'StartRecord']);
  assert.deepEqual([(await f.status()).streaming, (await f.status()).recording, (await f.status()).recordingKnown], [true, false, true]);
  f.fake.confirmRecord();
  await until(async () => (await f.status()).recording, 'record started');
  await f.recordEvent('PAUSED', false);
  assert.equal((await f.status()).recording, true);
  assert.deepEqual(await f.stream('stop'), stopped);
  assert.deepEqual(f.calls(), ['StartStream', 'StartRecord', 'StopStream']);
  assert.deepEqual([(await f.status()).streaming, (await f.status()).recording], [true, true]);
  f.fake.confirmStream();
  await until(() => f.calls().includes('StopRecord'), 'StopRecord');
  assert.deepEqual([(await f.status()).streaming, (await f.status()).recording, (await f.status()).recordingKnown], [false, true, true]);
  f.fake.confirmRecord();
  await until(async () => !(await f.status()).recording, 'record stopped');
  assert.deepEqual(f.calls(), ['StartStream', 'StartRecord', 'StopStream', 'StopRecord']);
  assert.equal((await f.status()).recordingWarning, null);
});

test('OBS stream-start timeout warns at two minutes and never records on late confirmation', async t => {
  const f = await fixture(t, { deferStreamConfirmation: true });
  assert.deepEqual(await f.stream('start'), started);
  f.expireBy(119_999);
  assert.equal((await f.status()).recordingWarning, null);
  f.expireBy(120_000);
  const expired = await f.status();
  assert.deepEqual([expired.streaming, expired.recording, expired.recordingWarning], [false, false, STREAM_START_TIMEOUT]);
  assert.deepEqual(f.calls(), ['StartStream']);
  f.fake.confirmStream();
  await until(async () => (await f.status()).streaming, 'late stream confirmation');
  await f.sync();
  assert.deepEqual(f.calls(), ['StartStream']);
  assert.equal((await f.status()).recordingWarning, STREAM_START_TIMEOUT);
});

test('OBS connection loss while waiting warns and drops the recording intent', async t => {
  const f = await fixture(t, { deferStreamConfirmation: true });
  assert.deepEqual(await f.stream('start'), started);
  f.fake.invalidateSession();
  await until(async () => (await f.status()).state === 'error', 'invalidated session');
  const lost = await f.status();
  assert.deepEqual([lost.streamingKnown, lost.recording, lost.recordingWarning], [false, false, STREAM_START_UNCERTAIN]);
  f.expireBy(120_000);
  f.fake.confirmStream();
  assert.equal((await f.api('POST', '/api/program/connect', {})).status, 200);
  await until(async () => {
    const status = await f.status();
    return status.state === 'conectado' && status.streaming;
  }, 'reconnected to live OBS');
  await f.sync();
  assert.deepEqual(f.calls(), ['StartStream']);
  assert.equal((await f.status()).recordingWarning, STREAM_START_UNCERTAIN);
});

test('a rejected OBS stream start only reports the stream error', async t => {
  const f = await fixture(t);
  const before = await f.api('GET', '/api/session'), archives = await f.api('GET', '/api/sessions');
  f.fake.failRequest('StartStream');
  assert.deepEqual(await f.stream('start'), { status: 500, body: { error: 'OBS rechazó la petición «StartStream».' } });
  f.expireBy(120_000);
  const status = await f.status();
  assert.deepEqual([status.streaming, status.recording, status.recordingWarning], [false, false, null]);
  assert.deepEqual(f.calls(), ['StartStream']);
  assert.deepEqual(await f.api('GET', '/api/session'), before); assert.deepEqual(await f.api('GET', '/api/sessions'), archives);
});

test('generic OBS streaming supersedes a pending dock recording without warning', async t => {
  const f = await fixture(t, { deferStreamConfirmation: true });
  assert.deepEqual(await f.stream('start'), started);
  assert.deepEqual(await f.command('meld.toggleStreamingAction'), ok);
  f.fake.confirmStream();
  await until(async () => (await f.status()).streaming, 'generic stream confirmed');
  await f.sync();
  f.expireBy(120_000);
  assert.deepEqual(f.calls(), ['StartStream', 'ToggleStream']);
  assert.equal((await f.status()).recordingWarning, null);
});

test('pre-existing recording, externally started streams and disabled setting are never taken over', async t => {
  const existing = await fixture(t, { recording: true });
  assert.deepEqual([(await existing.status()).recording, (await existing.status()).recordingKnown], [true, true]);
  assert.deepEqual(await existing.stream('start'), started);
  assert.deepEqual(await existing.stream('stop'), stopped);
  assert.deepEqual(existing.calls(), ['StartStream', 'StopStream']);
  assert.equal((await existing.status()).recording, true);
  assert.equal((await existing.status()).recordingWarning, null);
  const external = await fixture(t);
  assert.deepEqual(await external.command('meld.toggleStreamingAction'), ok);
  assert.deepEqual(await external.command('meld.toggleStreamingAction'), ok);
  assert.deepEqual(external.calls(), ['ToggleStream', 'ToggleStream']);
  const disabled = await fixture(t, { recordOnStart: false });
  assert.deepEqual(await disabled.stream('start'), started);
  assert.deepEqual(await disabled.stream('stop'), stopped);
  assert.deepEqual(disabled.calls(), ['StartStream', 'StopStream']);
  assert.equal((await disabled.status()).recordingWarning, null);
});

test('stream RECONNECTING keeps ownership; an external stream stop never stops the recording', async t => {
  const f = await fixture(t); await startOwned(f);
  for (const state of ['RECONNECTING', 'RECONNECTED']) {
    f.fake.emit('StreamStateChanged', { outputActive: state === 'RECONNECTED', outputState: `OBS_WEBSOCKET_OUTPUT_${state}` });
    await f.recordEvent('STARTED', true);
    assert.deepEqual([(await f.status()).streaming, (await f.status()).recording], [true, true]);
  }
  assert.deepEqual(await f.stream('stop'), stopped);
  await until(() => f.calls().includes('StopRecord'), 'StopRecord');
  await until(async () => !(await f.status()).recording, 'record stopped');
  assert.deepEqual(f.calls(), ['StartStream', 'StartRecord', 'StopStream', 'StopRecord']);
  const g = await fixture(t); await startOwned(g);
  g.fake.emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
  await g.recordEvent('STARTED', true);
  await until(async () => !(await g.status()).streaming, 'external stop');
  assert.equal((await g.status()).recording, true);
  assert.deepEqual(g.calls(), ['StartStream', 'StartRecord']);
});

test('a recording started in OBS before stream confirmation is not taken over', async t => {
  const f = await fixture(t, { deferStreamConfirmation: true });
  assert.deepEqual(await f.stream('start'), started);
  await f.recordEvent('STARTED', true);
  assert.deepEqual([(await f.status()).streaming, (await f.status()).recording], [false, true]);
  assert.deepEqual(f.calls(), ['StartStream']);
  f.expireBy(120_000);
  assert.equal((await f.status()).recordingWarning, null);
  f.fake.confirmStream();
  await until(async () => (await f.status()).streaming, 'live');
  await f.recordEvent('STARTED', true);
  assert.deepEqual(f.calls(), ['StartStream']);
  assert.deepEqual(await f.stream('stop'), stopped);
  f.fake.confirmStream();
  await until(async () => !(await f.status()).streaming, 'stopped');
  await f.recordEvent('STARTED', true);
  assert.equal((await f.status()).recording, true);
  assert.deepEqual(f.calls(), ['StartStream', 'StopStream']);
});

test('a manual recording command revokes ownership before the RPC, including a rejected command', async t => {
  for (const rejected of [false, true]) {
    const f = await fixture(t); await startOwned(f);
    if (rejected) {
      assert.deepEqual(await f.command('meld.startRecordingAction'), { status: 500, body: { error: 'OBS rechazó la petición «StartRecord».' } });
    } else {
      assert.deepEqual(await f.command('meld.toggleRecordingAction'), ok);
      assert.deepEqual(await f.command('meld.toggleRecordingAction'), ok);
    }
    assert.equal((await f.status()).recording, true);
    assert.deepEqual(await f.stream('stop'), stopped);
    assert.equal((await f.status()).recording, true);
    assert.deepEqual(f.calls(), rejected ? ['StartStream', 'StartRecord', 'StartRecord', 'StopStream']
      : ['StartStream', 'StartRecord', 'ToggleRecord', 'ToggleRecord', 'StopStream']);
  }
});

test('failed recording start or stop warns without changing streaming or retrying', async t => {
  const start = await fixture(t);
  start.fake.failRequest('StartRecord');
  assert.deepEqual(await start.stream('start'), started);
  await until(async () => !!(await start.status()).recordingWarning, 'start warning');
  assert.deepEqual([(await start.status()).streaming, (await start.status()).recording, (await start.status()).recordingWarning],
    [true, false, 'No se pudo iniciar la grabación en el programa de emisión. Comprueba la grabación.']);
  assert.deepEqual(await start.stream('stop'), stopped);
  assert.deepEqual(start.calls(), ['StartStream', 'StartRecord', 'StopStream']);
  const stop = await fixture(t); await startOwned(stop);
  stop.fake.failRequest('StopRecord');
  assert.deepEqual(await stop.stream('stop'), stopped);
  await until(async () => !!(await stop.status()).recordingWarning, 'stop warning');
  assert.deepEqual([(await stop.status()).streaming, (await stop.status()).recording, (await stop.status()).recordingWarning],
    [false, true, 'No se pudo detener la grabación en el programa de emisión. Comprueba la grabación.']);
  assert.deepEqual(stop.calls(), ['StartStream', 'StartRecord', 'StopStream', 'StopRecord']);
});

test('disconnect revokes recording ownership and reconnect waits for confirmed recording status', async t => {
  const f = await fixture(t); await startOwned(f);
  f.fake.failRequest('GetRecordStatus');
  f.drop();
  await until(async () => (await f.status()).error === 'OBS no informó el estado de la grabación.', 'failed record status');
  let status = await f.status();
  assert.deepEqual([status.state, status.recording, status.recordingKnown], ['reintentando', false, false]);
  f.fake.failRequest('GetRecordStatus', null);
  await until(async () => (await f.status()).state === 'conectado', 'reconnected');
  status = await f.status();
  assert.deepEqual([status.streaming, status.recording, status.recordingKnown], [true, true, true]);
  assert.deepEqual(await f.stream('stop'), stopped);
  assert.equal((await f.status()).recording, true);
  assert.deepEqual(f.calls(), ['StartStream', 'StartRecord', 'StopStream']);
});

test('a transitional recording event during initial status cannot make OBS ready', async t => {
  const f = await fixture(t, { waitReady: false, delayStatus: 200 });
  await until(() => f.fake.requests.some(r => r.requestType === 'GetRecordStatus'), 'record status query');
  f.fake.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING', outputPath: null });
  await until(async () => ['reintentando', 'conectado'].includes((await f.status()).state), 'first status outcome');
  const status = await f.status();
  assert.deepEqual([status.state, status.recording, status.recordingKnown, status.error],
    ['reintentando', false, false, 'OBS no informó el estado de la grabación.']);
  f.fake.delayRequest('GetRecordStatus', 0);
  await until(async () => (await f.status()).state === 'conectado', 'confirmed retry');
  assert.deepEqual([(await f.status()).recording, (await f.status()).recordingKnown], [false, true]);
});
