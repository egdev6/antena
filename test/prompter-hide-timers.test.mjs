// Scheduled messages come back through the chat as your own messages: the server tags their echo
// with `timer: true` so the prompter can hide them (prompter.hideTimers). Fake providers, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';

async function start(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'egdev-hide-timers-'));
  const app = await createApp({ dataDir, mediaDir: path.join(dataDir, 'media'), log: () => {} });
  let gate = null;
  const sent = [], ytSent = [], announced = [];
  const fake = { twFail: false };
  app.twitch.sendChat = async text => {
    if (gate) await gate;
    if (fake.twFail) throw new Error('Twitch down');
    sent.push(text);
    return { message_id: sent.length === 1 ? 'abc' : `abc${sent.length}`, is_sent: true };
  };
  app.twitch.sendAnnouncement = async text => { announced.push(text); return { announced: true }; };
  app.twitch.status.user = 'canal-ficticio';
  app.twitch.userId = 'autor-twitch-ficticio';
  app.youtube.sendChat = async text => { ytSent.push(text); return { id: 'yt-1', sent: true }; };
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error); return d;
  };
  t.after(async () => {
    await new Promise(r => { app.timers.stop(); app.server.closeAllConnections(); app.server.close(r); });
    await rm(dataDir, { recursive: true, force: true });
  });
  const timer = async fields => (await call('POST', '/api/timers', { message: 'Follow the channel', intervalMin: 5, minChatLines: 0, onlyWhenLive: false, ...fields })).timer;
  const own = (id, text, platform = 'twitch') => ({
    id, at: new Date().toISOString(), platform, user: 'Canal ficticio', login: 'canal-ficticio',
    ...(platform === 'twitch' ? { authorId: app.twitch.userId } : {}), text, owner: true,
  });
  const chat = async () => {
    const d = await call('GET', '/api/chat');
    return Array.isArray(d) ? d : d.chat || d.messages;
  };
  return { app, base, call, timer, own, chat, sent, ytSent, announced, fake, hold: () => { let open; gate = new Promise(r => { open = r; }); return () => { gate = null; open(); }; } };
}

test('S-131: el eco temprano se identifica por cuenta y texto expandido antes del filtro local', async t => {
  const { app, call, timer, own, chat, sent } = await start(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2030-01-01T10:00:00Z') });
  await call('PUT', '/api/config', { filters: { enabled: true, blockLinks: true } });
  const tm = await timer({ message: 'Café de {channel} https://ejemplo.test' });
  const expanded = 'Café de canal-ficticio https://ejemplo.test';
  const echo = { ...own('tw:eco', 'Cafe\u0301 de\u00a0canal-ficticio  https://ejemplo.test'), owner: false };
  app.twitch.sendChat = async text => {
    sent.push(text);
    app.chat.emit('message', { ...echo, id: 'tw:otro-autor', authorId: 'otro-id' });
    app.youtube.emit('chat', { ...echo, id: 'yt:otra-plataforma', platform: 'youtube' }, {});
    app.chat.emit('message', { ...echo, id: 'tw:antiguo', at: new Date(Date.now() - 10_000).toISOString() });
    await call('POST', '/api/chat/simulate', { user: 'Canal ficticio', text: expanded, owner: true });
    app.chat.emit('message', echo);
    return { message_id: 'eco', is_sent: true };
  };
  const result = await call('POST', `/api/timers/${tm.id}/fire`);
  assert.deepEqual(result, { id: tm.id, chat: { message_id: 'eco', is_sent: true }, alert: null, error: null,
    platforms: { twitch: { ok: true, kind: 'message', result: { message_id: 'eco', is_sent: true } } } });
  assert.deepEqual(sent, [expanded]);
  const rows = await chat();
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.filter(m => m.timer).map(m => m.id), ['tw:eco']);
  assert.deepEqual(rows.map(m => m.owner), [false, false, false, true, false]);
  assert.equal(rows[3].text, expanded, 'el propietario sigue sin pasar por el filtro de enlaces');
  assert.equal(rows[4].text, 'Cafe\u0301 de\u00a0canal-ficticio  [enlace]', 'la cuenta no propietaria sigue pasando por el filtro');
  assert.ok(rows.every(m => !Object.hasOwn(m, 'authorId')), 'la identidad de autor no es pública');
  const [{ runtime }] = await call('GET', '/api/timers');
  assert.deepEqual({ runs: runtime.runs, lines: runtime.lines }, { runs: 1, lines: 4 });
});

test('S-131: un ID de envío conocido distingue el eco de un texto manual idéntico', async t => {
  const { app, call, timer, own, chat, sent, ytSent } = await start(t);
  const tm = await timer({ destination: 'both' });
  const result = await call('POST', `/api/timers/${tm.id}/fire`);
  assert.deepEqual(result.platforms, {
    twitch: { ok: true, kind: 'message', result: { message_id: 'abc', is_sent: true } },
    youtube: { ok: true, kind: 'message', result: { id: 'yt-1', sent: true } },
  });
  assert.deepEqual(sent, ['Follow the channel']);
  assert.deepEqual(ytSent, sent);
  app.chat.emit('message', own('tw:manual', sent[0]));
  app.chat.emit('message', { ...own('tw:abc', 'Otra cuenta'), authorId: 'otro-id' });
  app.youtube.emit('chat', own('yt:manual', ytSent[0], 'youtube'), {});
  app.chat.emit('message', { ...own('tw:abc', 'Texto modificado por Twitch'), owner: false });
  app.youtube.emit('chat', { ...own('yt:yt-1', 'Texto modificado por YouTube', 'youtube'), owner: false }, {});
  app.chat.emit('message', own('tw:después', sent[0]));
  const rows = await chat();
  assert.deepEqual(rows.map(m => [m.id, m.timer === true, m.owner]), [
    ['tw:manual', false, true], ['tw:abc', false, true], ['yt:manual', false, true],
    ['tw:abc', true, false], ['yt:yt-1', true, false], ['tw:después', false, true],
  ]);
});

test('S-131: YouTube usa el ID de la cuenta autorizada para reconocer un eco temprano de otra cuenta', async t => {
  const { app, base, call, timer, own, chat, ytSent } = await start(t);
  await call('PUT', '/api/config', { youtube: { clientId: 'cliente-ficticio', clientSecret: 'secreto-ficticio' } });
  const token = { access_token: 'oauth-ficticio', expires_in: 3600 };
  app.youtube.tokenCall = async () => token;
  app.youtube.api = async () => ({ items: [{ id: 'canal-bot-ficticio', snippet: { title: 'Bot ficticio' } }] });
  const { url } = await call('POST', '/api/youtube/auth');
  const state = new URL(url).searchParams.get('state');
  const auth = await fetch(`${base}/oauth/youtube?code=prueba&state=${encodeURIComponent(state)}`);
  assert.equal(auth.status, 200);
  assert.ok((await auth.text()).includes('<h1>YouTube conectado</h1><p>Cuenta: <b>Bot ficticio</b>.'));
  app.youtube.sendChat = async text => {
    ytSent.push(text);
    const echo = { ...own('yt:eco', text, 'youtube'), user: 'Bot ficticio', owner: false };
    app.youtube.emit('chat', { ...echo, id: 'yt:homónimo', authorId: 'otro-canal' }, {});
    app.youtube.emit('chat', { ...echo, authorId: 'canal-bot-ficticio' }, {});
    return { id: 'eco', sent: true };
  };
  const tm = await timer({ destination: 'youtube' });
  const result = await call('POST', `/api/timers/${tm.id}/fire`);
  assert.deepEqual(result.platforms, { youtube: { ok: true, kind: 'message', result: { id: 'eco', sent: true } } });
  assert.deepEqual(ytSent, ['Follow the channel']);
  assert.deepEqual((await chat()).map(m => [m.id, m.text, m.owner, m.timer === true]), [
    ['yt:homónimo', ytSent[0], false, false], ['yt:eco', ytSent[0], false, true],
  ]);
});

test('the echo of a scheduled message is tagged timer: true (matched by id)', async t => {
  const { app, timer, own, chat } = await start(t);
  const tm = await timer({});
  await app.timers.fire(tm.id);
  app.engine.handleChat(own('tw:abc', 'Follow the channel'), { source: 'twitch' });
  const m = (await chat()).find(x => x.id === 'tw:abc');
  assert.equal(m.timer, true);
});

test('the echo is tagged even when it arrives before the send resolves (matched by text)', async t => {
  const { app, timer, own, chat, hold } = await start(t);
  const tm = await timer({});
  const release = hold();
  const firing = app.timers.fire(tm.id);
  await new Promise(r => setTimeout(r, 20));
  app.engine.handleChat(own('tw:other', 'Follow the channel'), { source: 'twitch' });
  release();
  await firing;
  assert.equal((await chat()).find(x => x.id === 'tw:other').timer, true);
});

test('YouTube echo of a scheduled message is tagged too', async t => {
  const { app, timer, own, chat } = await start(t);
  const tm = await timer({ destination: 'youtube' });
  await app.timers.fire(tm.id);
  app.engine.handleChat(own('yt:yt-1', 'Follow the channel', 'youtube'), { source: 'youtube' });
  assert.equal((await chat()).find(x => x.id === 'yt:yt-1').timer, true);
});

test('a message you type with the same text is not tagged once the echo was used', async t => {
  const { app, timer, own, chat } = await start(t);
  const tm = await timer({});
  await app.timers.fire(tm.id);
  app.engine.handleChat(own('tw:abc', 'Follow the channel'), { source: 'twitch' });
  app.engine.handleChat(own('tw:typed', 'Follow the channel'), { source: 'twitch' });
  const list = await chat();
  assert.equal(list.find(x => x.id === 'tw:typed').timer, undefined);
});

test('regression: own messages and viewer messages without a scheduled send are not tagged', async t => {
  const { app, own, chat } = await start(t);
  app.engine.handleChat(own('tw:mine', 'Hello chat'), { source: 'twitch' });
  app.engine.handleChat({ id: 'tw:viewer', at: Date.now(), platform: 'twitch', user: 'ana', login: 'ana', text: 'Hello chat' }, { source: 'twitch' });
  const list = await chat();
  assert.equal(list.find(x => x.id === 'tw:mine').timer, undefined);
  assert.equal(list.find(x => x.id === 'tw:viewer').timer, undefined);
});

test('a viewer repeating the scheduled text is not tagged', async t => {
  const { app, timer, chat } = await start(t);
  const tm = await timer({});
  await app.timers.fire(tm.id);
  app.engine.handleChat({ id: 'tw:copycat', at: Date.now(), platform: 'twitch', user: 'ana', login: 'ana', text: 'Follow the channel' }, { source: 'twitch' });
  assert.equal((await chat()).find(x => x.id === 'tw:copycat').timer, undefined);
});

test('prompter.hideTimers is off by default and can be saved', async t => {
  const { call } = await start(t);
  assert.equal((await call('GET', '/api/config')).prompter.hideTimers, false);
  await call('POST', '/api/config/set', { path: 'prompter.hideTimers', value: true });
  assert.equal((await call('GET', '/api/config')).prompter.hideTimers, true);
});

const waitFor = async (cond, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) assert.fail('condition not met in time'); await new Promise(r => setTimeout(r, 10)); }
};

test('a failed send leaves no echo: a later own message with the same text is not tagged', async t => {
  const { app, timer, own, chat, fake } = await start(t);
  const tm = await timer({});
  fake.twFail = true;
  const out = await app.timers.fire(tm.id);
  assert.equal(out.platforms.twitch.ok, false);
  app.engine.handleChat(own('tw:typed', 'Follow the channel'), { source: 'twitch' });
  assert.equal((await chat()).find(x => x.id === 'tw:typed').timer, undefined);
});

test('an echo that arrives after two minutes is not tagged', async t => {
  const { app, timer, own, chat } = await start(t);
  const tm = await timer({});
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await app.timers.fire(tm.id);
  t.mock.timers.tick(2 * 60_000 + 1);
  app.engine.handleChat(own('tw:abc', 'Follow the channel'), { source: 'twitch' });
  assert.equal((await chat()).find(x => x.id === 'tw:abc').timer, undefined);
});

test('a Twitch announcement registers no echo; with both destinations YouTube is still tagged', async t => {
  const { app, timer, own, chat, announced, ytSent } = await start(t);
  const tm = await timer({ announce: true, destination: 'both' });
  await app.timers.fire(tm.id);
  assert.deepEqual(announced, ['Follow the channel']);
  assert.deepEqual(ytSent, ['Follow the channel']);
  app.engine.handleChat(own('tw:typed', 'Follow the channel'), { source: 'twitch' });
  app.engine.handleChat(own('yt:yt-1', 'Follow the channel', 'youtube'), { source: 'youtube' });
  const list = await chat();
  assert.equal(list.find(x => x.id === 'tw:typed').timer, undefined);
  assert.equal(list.find(x => x.id === 'yt:yt-1').timer, true);
});

test('with both destinations each platform echo is tagged once', async t => {
  const { app, timer, own, chat } = await start(t);
  const tm = await timer({ destination: 'both' });
  await app.timers.fire(tm.id);
  app.engine.handleChat(own('tw:abc', 'Follow the channel'), { source: 'twitch' });
  app.engine.handleChat(own('yt:yt-1', 'Follow the channel', 'youtube'), { source: 'youtube' });
  app.engine.handleChat(own('yt:2', 'Follow the channel', 'youtube'), { source: 'youtube' });
  const list = await chat();
  assert.equal(list.find(x => x.id === 'tw:abc').timer, true);
  assert.equal(list.find(x => x.id === 'yt:yt-1').timer, true);
  assert.equal(list.find(x => x.id === 'yt:2').timer, undefined);
});

test('regression: the echo of a chat-reply command is not tagged', async t => {
  const { app, call, own, chat, sent } = await start(t);
  const { command } = await call('POST', '/api/commands', { trigger: '!web', cooldownSec: 0, userCooldownSec: 0, outputMode: 'chat', chatReply: 'see egdev.dev' });
  assert.ok(command.id);
  await call('POST', '/api/chat/simulate', { user: 'Ana', text: '!web', platform: 'twitch' });
  await waitFor(() => sent.length === 1);
  assert.deepEqual(sent, ['see egdev.dev']);
  app.engine.handleChat(own('tw:reply', 'see egdev.dev'), { source: 'twitch' });
  assert.equal((await chat()).find(x => x.id === 'tw:reply').timer, undefined);
});

test('regression: viewers still count toward minChatLines and the timer echo does not', async t => {
  const { app, call, timer, own } = await start(t);
  const tm = await timer({});
  await app.timers.fire(tm.id);
  const lines = async () => (await call('GET', '/api/timers')).find(x => x.id === tm.id).runtime.lines;
  assert.equal(await lines(), 0);
  app.engine.handleChat(own('tw:abc', 'Follow the channel'), { source: 'twitch' });
  assert.equal(await lines(), 0);
  app.engine.handleChat({ id: 'tw:v', at: Date.now(), platform: 'twitch', user: 'ana', login: 'ana', text: 'hi' }, { source: 'twitch' });
  assert.equal(await lines(), 1);
});
