// Event → alert mapping (#130): one test per platform event type, with payloads shaped like
// the official EventSub reference and YouTube liveChatMessages docs. Synthetic names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { normalizeTwitch, normalizeYouTube, buildAlert, ALERT_TYPES } from '../src/alerts.mjs';
import { Twitch, SCOPES } from '../src/twitch.mjs';
import { YouTube } from '../src/youtube.mjs';
import { Bus } from '../src/bus.mjs';
import { Engine } from '../src/engine.mjs';
import { Session } from '../src/session.mjs';

const at = '2026-11-12T10:00:00Z';
const broadcaster = { broadcaster_user_id: '9', broadcaster_user_login: 'canal', broadcaster_user_name: 'Canal' };
const viewer = { user_id: '1', user_login: 'ana', user_name: 'Ana' };
const author = { channelId: 'UC-viewer', displayName: 'Ana', isChatOwner: false };
const ytItem = (type, id, details, who = author) => ({
  kind: 'youtube#liveChatMessage', id,
  snippet: { type, liveChatId: 'chat', authorChannelId: who.channelId, publishedAt: at, ...details },
  authorDetails: who,
});
const tw = normalizeTwitch;
const yt = (type, details) => normalizeYouTube(ytItem(type, 'm1', details));

// Synthetic producers → the actual engine and SSE bus. The session writer does not touch disk.
function pipeline(t, platform) {
  const store = { config: { youtube: { pollSeconds: 8 } }, secrets: {} };
  const bus = new Bus(), session = new Session(tmpdir(), { writer: async () => {} });
  const engine = new Engine({ store, bus, session, log: () => {} });
  const cards = [];
  bus.addClient({ write(frame) {
    if (frame.startsWith('event: alert\n')) cards.push(JSON.parse(frame.split('\n')[1].slice('data: '.length)));
    return true;
  } }, 'overlay');
  t.after(() => session.flush());
  function expect(expected) {
    assert.deepEqual(cards.map(({ type, title, text, sub, vars }) => [type, title, text, sub, vars]), expected);
    assert.deepEqual(cards.map(a => a.platform), expected.map(([type]) => type === 'streak' ? 'egdev' : platform));
    assert.deepEqual(session.timeline().map(({ type, text, sub }) => [type, text, sub]),
      expected.map(([type, , text, sub]) => [type, text, sub]));
  }
  return { store, engine, expect, totals: () => session.totals() };
}

function checkTwitch(t, type, cases) {
  const f = pipeline(t, 'twitch');
  const twitch = new Twitch(f.store, () => {});
  twitch.on('event', e => f.engine.handleEvent(e));
  const expected = [];
  for (const [i, [payload, card]] of cases.entries()) {
    const event = { ...broadcaster, ...payload };
    const before = f.totals();
    twitch.emitEvent(`notification-${i}`, type, event);
    if (card) expected.push(card);
    else assert.deepEqual(f.totals(), before);
    f.expect(expected);
    const totals = f.totals();
    twitch.emitEvent(`notification-${i}`, type, event);
    f.expect(expected);
    assert.deepEqual(f.totals(), totals, 'redelivery must not change counters');
  }
}

async function youtubePipeline(t) {
  const f = pipeline(t, 'youtube');
  const youtube = new YouTube(f.store, () => {});
  youtube.on('event', e => f.engine.handleEvent(e));
  youtube.running = true;
  youtube.status.liveChatId = 'chat';
  t.after(() => youtube.quiescePoll());
  async function poll(...items) {
    youtube.api = async () => ({ items, nextPageToken: 'next', pollingIntervalMillis: 8_000 });
    await youtube.poll();
    clearTimeout(youtube.timer);
  }
  await poll(); // The first page is a silent baseline.
  const expected = [];
  async function check(item, card) {
    await poll(item);
    expected.push(card);
    f.expect(expected);
    const totals = f.totals();
    await poll(item);
    f.expect(expected);
    assert.deepEqual(f.totals(), totals, 'polling the same message id must not change counters');
  }
  return { expect: f.expect, totals: f.totals, check, poll };
}

// ---------- Twitch EventSub ----------

test('Twitch channel.follow v2 → follow', t => {
  checkTwitch(t, 'channel.follow', [[{ ...viewer, followed_at: at },
    ['follow', 'Nuevo seguidor', 'Ana', 'gracias por seguir el canal', { user: 'Ana' }]]]);
});

test('Twitch channel.subscribe → sub; gifted subs are left to the gift alert', t => {
  checkTwitch(t, 'channel.subscribe', [
    [{ ...viewer, tier: '2000', is_gift: false }, ['sub', 'Nueva suscripción', 'Ana', 'se suscribe · tier 2', { user: 'Ana', tier: 2 }]],
    [{ ...viewer, tier: '2000', is_gift: true }, null],
  ]);
});

test('Twitch channel.subscription.message → resub with cumulative months and optional message', t => {
  const shared = { ...viewer, tier: '3000', cumulative_months: 15, streak_months: 3, duration_months: 1 };
  checkTwitch(t, 'channel.subscription.message', [
    [{ ...shared, message: { text: 'Gran directo', emotes: [] } },
      ['resub', 'Resuscripción', 'Ana', '15 meses · Gran directo', { user: 'Ana', tier: 3, months: 15, message: 'Gran directo' }]],
    [{ ...shared, streak_months: null, message: { text: '', emotes: [] } },
      ['resub', 'Resuscripción', 'Ana', '15 meses', { user: 'Ana', tier: 3, months: 15, message: '' }]],
  ]);
});

test('Twitch channel.subscription.gift → giftsub; anonymous gifts stay anonymous', t => {
  checkTwitch(t, 'channel.subscription.gift', [
    [{ ...viewer, total: 5, tier: '1000', cumulative_total: 20, is_anonymous: false },
      ['giftsub', 'Subs regaladas', 'Ana', 'regala 5 subs', { user: 'Ana', amount: 5, tier: 1 }]],
    [{ user_id: null, user_login: null, user_name: null, total: 1, tier: '1000', cumulative_total: null, is_anonymous: true },
      ['giftsub', 'Subs regaladas', 'Anónimo', 'regala 1 subs', { user: 'Anónimo', amount: 1, tier: 1 }]],
  ]);
});

test('Twitch channel.cheer → cheer without cheermotes, including anonymous cheers', t => {
  checkTwitch(t, 'channel.cheer', [
    [{ ...viewer, is_anonymous: false, message: 'Cheer100 Cheer200 genial', bits: 300 },
      ['cheer', 'Bits', 'Ana', '300 bits · genial', { user: 'Ana', amount: 300, message: 'genial' }]],
    [{ user_id: null, user_login: null, user_name: null, is_anonymous: true, message: '', bits: 1000 },
      ['cheer', 'Bits', 'Anónimo', '1000 bits', { user: 'Anónimo', amount: 1000, message: '' }]],
  ]);
});

test('Twitch channel.raid → raid with the source broadcaster and viewers', t => {
  checkTwitch(t, 'channel.raid', [[{
    from_broadcaster_user_id: '1', from_broadcaster_user_login: 'ana', from_broadcaster_user_name: 'Ana',
    to_broadcaster_user_id: '9', to_broadcaster_user_login: 'canal', to_broadcaster_user_name: 'Canal', viewers: 80,
  }, ['raid', 'Raid', 'Ana', 'llega con 80 personas', { user: 'Ana', amount: 80 }]]]);
});

test('Twitch channel points redemption → redemption with reward and input', t => {
  checkTwitch(t, 'channel.channel_points_custom_reward_redemption.add', [[{
    ...viewer, id: 'redemption-1', user_input: 'agua', status: 'unfulfilled', redeemed_at: at,
    reward: { id: 'reward-1', title: 'Hidratarse', cost: 100, prompt: '' },
  }, ['redemption', 'Recompensa', 'Ana', 'Hidratarse · agua', { user: 'Ana', reward: 'Hidratarse', cost: 100, input: 'agua' }]]]);
});

test('Twitch channel.bits.use keeps the Power-up message intact and leaves plain cheers to channel.cheer', t => {
  checkTwitch(t, 'channel.bits.use', [
    [{ ...viewer, bits: 50, type: 'power_up', power_up: { type: 'gigantify_an_emote', emote: { id: '1', name: 'Kappa' }, message_effect_id: null }, custom_power_up: null, message: null },
      ['cheer', 'Bits', 'Ana', '50 bits', { user: 'Ana', amount: 50, message: '', powerUp: 'gigantify_an_emote' }]],
    [{ ...viewer, bits: 100, type: 'power_up', power_up: { type: 'message_effect', emote: null, message_effect_id: 'rainbow' }, custom_power_up: null,
      message: { text: 'Qué bien la v2', fragments: [{ type: 'text', text: 'Qué bien la v2', cheermote: null, emote: null }] } },
      ['cheer', 'Bits', 'Ana', '100 bits · Qué bien la v2', { user: 'Ana', amount: 100, message: 'Qué bien la v2', powerUp: 'message_effect' }]],
    [{ ...viewer, bits: 200, type: 'custom_power_up', power_up: null, custom_power_up: { title: 'Celebración', reward_id: 'reward-1' }, message: null },
      ['cheer', 'Bits', 'Ana', '200 bits', { user: 'Ana', amount: 200, message: '', powerUp: 'custom_power_up' }]],
    [{ ...viewer, bits: 100, type: 'cheer', power_up: null, custom_power_up: null,
      message: { text: 'Cheer100', fragments: [{ type: 'cheermote', text: 'Cheer100', cheermote: { prefix: 'Cheer', bits: 100, tier: 100 }, emote: null }] } }, null],
  ]);
});

test('Twitch requests the expected EventSub versions and broadcaster conditions', async () => {
  assert.ok(SCOPES.includes('bits:read'));
  const twitch = new Twitch({ config: { twitch: { clientId: 'synthetic' } }, secrets: {} }, () => {});
  twitch.userId = '9'; twitch.stopped = false;
  twitch.setStatus({ scopes: ['user:read:chat'] });
  const calls = [];
  twitch.helix = async (method, path, body) => {
    assert.equal(method, 'POST');
    assert.equal(path, '/eventsub/subscriptions');
    calls.push(body);
    return { ok: true, status: 202, data: {} };
  };
  await twitch.subscribeAll('session');
  assert.deepEqual(calls, [
    ['channel.follow', '2', { broadcaster_user_id: '9', moderator_user_id: '9' }],
    ['channel.subscribe', '1'], ['channel.subscription.message', '1'], ['channel.subscription.gift', '1'],
    ['channel.cheer', '1'], ['channel.bits.use', '1'],
    ['channel.raid', '1', { to_broadcaster_user_id: '9' }],
    ['channel.channel_points_custom_reward_redemption.add', '1'],
    ['channel.chat.notification', '1', { broadcaster_user_id: '9', user_id: '9' }],
  ].map(([type, version, condition = { broadcaster_user_id: '9' }]) => ({
    type, version, condition, transport: { method: 'websocket', session_id: 'session' },
  })));
});

test('Twitch channel.chat.notification → streak only for watch_streak', async t => {
  const notice = { chatter_user_id: '1', chatter_user_login: 'ana', chatter_user_name: 'Ana', chatter_is_anonymous: false,
    color: '#000000', badges: [], message_id: 'chat-message-1', message: { text: 'hola', fragments: [{ type: 'text', text: 'hola' }] } };
  checkTwitch(t, 'channel.chat.notification', [
    [{ ...notice, notice_type: 'watch_streak', watch_streak: { streak_count: 4, channel_points_awarded: 300 } },
      ['streak', 'Racha', 'Ana', '4 directos seguidos', { user: 'Ana', platform: 'twitch', count: 4, channelPointsAwarded: 300, message: 'hola' }]],
    [{ ...notice, notice_type: 'raid', raid: { user_id: '1', user_login: 'ana', user_name: 'Ana', viewer_count: 50, profile_image_url: 'https://example.test/ana.png' } }, null],
  ]);
  const doc = await readFile(new URL('../docs/eventos.md', import.meta.url), 'utf8');
  assert.match(doc, /\| `channel\.chat\.notification` \(1\) \| `streak` \|/);
  assert.match(doc, /\| `YouTube textMessageEvent` \| `streak` \|/);
  assert.equal(ALERT_TYPES.streak?.system, true);
  assert.equal(buildAlert('streak', { user: 'Ana', platform: 'youtube', count: 3 }, { alerts: {} }).sub, '3 directos seguidos');
});

test('S2 Twitch unknown types never alert', () => {
  for (const type of ['channel.update', 'channel.chat.message', 'channel.unknown']) assert.equal(tw(type, { user_name: 'Ana' }), null, type);
});

// ---------- YouTube liveChatMessages ----------

test('YouTube superChatEvent → superchat in currency units', async t => {
  const f = await youtubePipeline(t);
  await f.check(ytItem('superChatEvent', 'superchat-1', {
    superChatDetails: { amountMicros: '5000000', currency: 'EUR', amountDisplayString: '5,00 €', userComment: 'hola', tier: 2 },
  }), ['superchat', 'Super Chat', 'Ana', '5,00 € · hola', { user: 'Ana', amount: 5, amountText: '5,00 €', message: 'hola', currency: 'EUR' }]);
});

test('YouTube superStickerEvent → supersticker with its alt text available to templates', async t => {
  const f = await youtubePipeline(t);
  await f.check(ytItem('superStickerEvent', 'sticker-1', { superStickerDetails: {
    amountMicros: '2000000', currency: 'EUR', amountDisplayString: '2,00 €', tier: 1,
    superStickerMetadata: { stickerId: 's', altText: 'Gato bailando', language: 'es' },
  } }), ['supersticker', 'Super Sticker', 'Ana', '2,00 €', { user: 'Ana', amount: 2, amountText: '2,00 €', sticker: 'Gato bailando' }]);
});

test('YouTube newSponsorEvent → member, with level and upgrade flag for both joins and upgrades', async t => {
  const f = await youtubePipeline(t);
  for (const [id, level, upgrade] of [['join', 'Inicial', false], ['upgrade', 'Pro', true]]) {
    await f.check(ytItem('newSponsorEvent', id, { newSponsorDetails: { memberLevelName: level, isUpgrade: upgrade } }),
      ['member', 'Nuevo miembro', 'Ana', `se une como ${level}`, { user: 'Ana', level, upgrade }]);
  }
  assert.equal(yt('newSponsorEvent', {}).vars.level, 'miembro');
});

test('YouTube memberMilestoneChatEvent → milestone with months and comment', async t => {
  const f = await youtubePipeline(t);
  await f.check(ytItem('memberMilestoneChatEvent', 'milestone-1', {
    memberMilestoneChatDetails: { userComment: 'un año', memberMonth: 12, memberLevelName: 'Pro' },
  }), ['milestone', 'Miembro', 'Ana', '12 meses · un año', { user: 'Ana', months: 12, level: 'Pro', message: 'un año' }]);
});

const gifting = ytItem('membershipGiftingEvent', 'gifting-1', {
  membershipGiftingDetails: { giftMembershipsCount: 2, giftMembershipsLevelName: 'Pro' },
});
const giftCard = ['giftmember', 'Membresías regaladas', 'Ana', 'regala 2 membresías', { user: 'Ana', amount: 2, level: 'Pro' }];

test('YouTube membershipGiftingEvent → one giftmember alert for the batch', async t => {
  const f = await youtubePipeline(t);
  await f.check(gifting, giftCard);
});

test('YouTube giftMembershipReceivedEvent does not alert even with a distinct ID before or after gifting', async t => {
  const f = await youtubePipeline(t);
  const receipt = (id, name) => ytItem('giftMembershipReceivedEvent', id, {
    giftMembershipReceivedDetails: { memberLevelName: 'Pro', gifterChannelId: author.channelId, associatedMembershipGiftingMessageId: gifting.id },
  }, { channelId: `UC-${id}`, displayName: name });
  const empty = f.totals();
  await f.poll(receipt('recipient-1', 'Bea'));
  f.expect([]);
  assert.deepEqual(f.totals(), empty);
  await f.check(gifting, giftCard);
  const afterGift = f.totals();
  await f.poll(receipt('recipient-1', 'Bea'), receipt('recipient-2', 'Cris'));
  f.expect([giftCard]);
  assert.deepEqual(f.totals(), afterGift);
});

test('S1/S5 YouTube giftEvent maps documented single and combo gifts, including the sender', () => {
  for (const [comboCount, count, amount] of [[0, 1, 25], [3, 3, 75]]) {
    const giftDetails = { jewelsAmount: 25, giftName: 'Rosa', giftUrl: 'https://example.test/rosa.png',
      giftDuration: { seconds: '3', nanos: 0 }, hasVisualEffect: true, comboCount, altText: 'Una rosa', language: 'es' };
    assert.deepEqual(yt('giftEvent', { authorChannelId: 'UC-sender', giftDetails }), {
      type: 'jewels', senderId: 'UC-sender',
      vars: { user: 'Ana', giftName: 'Rosa', giftUrl: 'https://example.test/rosa.png', altText: 'Una rosa', jewelsAmount: 25, comboCount, count, amount },
    });
  }
  assert.equal(yt('giftEvent'), null, 'missing giftDetails is not a gift');
});

test('S5 a giftEvent without a numeric jewelsAmount is not a gift (no NaN alert)', () => {
  assert.equal(yt('giftEvent', { giftDetails: { giftName: 'Rosa', comboCount: 2 } }), null);
  assert.equal(yt('giftEvent', { giftDetails: { jewelsAmount: 'x', giftName: 'Rosa' } }), null);
});

test('S5/S7 the YouTube giftEvent documentation row is pinned', async () => {
  const docs = await readFile(new URL('../docs/eventos.md', import.meta.url), 'utf8');
  assert.match(docs, /\| `giftEvent` \| `jewels` \|[^\n]*giftDetails[^\n]*\|/);
});

test('S5 YouTube types without an alert design stay ignored (polls, chat, system)', () => {
  for (const type of ['pollDetails', 'textMessageEvent', 'tombstone', 'userBannedEvent', 'chatEndedEvent', 'sponsorOnlyModeStartedEvent', 'messageDeletedEvent']) {
    assert.equal(yt(type), null, type);
  }
});

test('S1/S2/S7 welcome chat mapping is documented and renders both default variants', async () => {
  const doc = await readFile(new URL('../docs/eventos.md', import.meta.url), 'utf8');
  assert.match(doc, /\| `Twitch chat` \/ `YouTube textMessageEvent` \| `welcome` \|/);
  assert.equal(ALERT_TYPES.welcome?.system, true);
  assert.equal(buildAlert('welcome', { user: 'Ana', returning: false }, { alerts: {} }).text, 'Primera vez de Ana hoy');
  assert.equal(buildAlert('welcome', { user: 'Ana', returning: true }, { alerts: {} }).text, '¡Ana, qué bueno verte de nuevo!');
});

test('S6 every non-watch_streak chat notice type stays silent', () => {
  for (const notice_type of ['community_sub_gift', 'gift_paid_upgrade', 'prime_paid_upgrade', 'unraid', 'pay_it_forward', 'bits_badge_tier', 'charity_donation', 'shared_chat_sub', 'shared_chat_resub', ''])
    assert.equal(tw('channel.chat.notification', { notice_type, chatter_user_name: 'A' }), null, notice_type);
});

test('S6 a watch_streak notice without a numeric streak_count does not alert', () => {
  assert.equal(tw('channel.chat.notification', { notice_type: 'watch_streak', chatter_user_name: 'A' }), null);
});
