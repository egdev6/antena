# Platform events → alerts

Alert mappings checked against the [Twitch EventSub reference](https://dev.twitch.tv/docs/eventsub/eventsub-subscription-types/)
and [YouTube `liveChatMessages`](https://developers.google.com/youtube/v3/live/docs/liveChatMessages).
`test/event-mapping.test.mjs` and `test/youtube-jewels.test.mjs` use synthetic payloads to check
rendered alerts and deduplication. No live accounts or Twitch CLI were used.

## Twitch (EventSub)

| EventSub type (version) | Alert | Event fields used | Notes |
| --- | --- | --- | --- |
| `channel.follow` (2) | `follow` | `user_name`, `user_id`, `followed_at` | Only the display name goes on the card. The ID and date feed the follower registry; the event also adds to the follower goal total (#132). |
| `channel.subscribe` (1) | `sub` | `user_name`, `tier`, `is_gift` | Ignored when `is_gift` is true: the gift batch alerts instead. |
| `channel.subscription.message` (1) | `resub` | `user_name`, `tier`, `cumulative_months`, `message.text` | A resub notice, not every automatic renewal. The message may be empty; the card still shows cumulative months. |
| `channel.subscription.gift` (1) | `giftsub` | `user_name`, `total`, `tier`, `is_anonymous` | Uses the batch total, not `cumulative_total`. Anonymous gifts show «Anónimo». |
| `channel.cheer` (1) | `cheer` | `user_name`, `bits`, `message`, `is_anonymous` | Anonymous cheers show «Anónimo». Twitch supplies plain text here, so stripping cheermotes is heuristic. |
| `channel.bits.use` (1) | `cheer` | `user_name`, `bits`, `type`, `message.text`, `message.fragments`, `power_up.type` | Only `power_up` / `custom_power_up`. Plain `cheer` is left to `channel.cheer`. When fragments are present, only `cheermote` fragments are removed, not ordinary text like `v2`. |
| `channel.raid` (1) | `raid` | `from_broadcaster_user_name`, `viewers` | Incoming raids only (`to_broadcaster_user_id` condition). |
| `channel.channel_points_custom_reward_redemption.add` (1) | `redemption` | `user_name`, `reward.title`, `reward.cost`, `user_input` | Custom Channel Points rewards. The card displays title and input; cost is available as `{cost}`. |
| `channel.chat.notification` (1) | `streak` | `chatter_user_name`, `chatter_user_id`, `watch_streak.streak_count`, `watch_streak.channel_points_awarded`, `message.text` | Only `notice_type: watch_streak` from someone other than the broadcaster. Other chat notices do not alert here. |

Redelivered notifications keep the same `metadata.message_id` (`tw:<message_id>` in Antena),
and the alert bus drops the second copy within its ten-minute window. Tier codes `1000`,
`2000` and `3000` map to 1, 2 and 3. Twitch [removed `combo` from `channel.bits.use` v1](https://dev.twitch.tv/docs/change-log/#2026-04-02);
there is no separate combo alert. We did not confirm live delivery, including overlap between
Power-ups and ordinary cheers beyond the documented type distinction.

## YouTube (live chat)

The name on each card comes from `authorDetails.displayName`. Regular alerts deduplicate by
`yt:<item.id>` in the same ten-minute window; the first poll is a silent baseline. Membership
messages require a channel with active memberships (YouTube Partner Program).

| `snippet.type` | Alert | Fields used (under `snippet`) | Notes |
| --- | --- | --- | --- |
| `superChatEvent` | `superchat` | `superChatDetails`: `amountMicros`, `amountDisplayString`, `currency`, `userComment` | The card shows the API's formatted amount and the comment; `{amount}` is in currency units. |
| `superStickerEvent` | `supersticker` | `superStickerDetails`: `amountMicros`, `amountDisplayString`, `superStickerMetadata.altText` | Shows the formatted amount. The sticker alt text is available as `{sticker}`. |
| `newSponsorEvent` | `member` | `newSponsorDetails`: `memberLevelName`, `isUpgrade` | Joins and upgrades use the same alert type; `{upgrade}` is true for upgrades. |
| `memberMilestoneChatEvent` | `milestone` | `memberMilestoneChatDetails`: `memberMonth`, `memberLevelName`, `userComment` | Shows months and comment; level is available as `{level}`. |
| `membershipGiftingEvent` | `giftmember` | `membershipGiftingDetails`: `giftMembershipsCount`, `giftMembershipsLevelName` | One alert for the batch, attributed to the gifter. |
| `giftMembershipReceivedEvent` | — | None for alerts; `giftMembershipReceivedDetails.associatedMembershipGiftingMessageId` links the receipt to its batch. | One message per recipient, with its own ID. No alert or counter increment; the batch alert covers it even if the receipt arrives first. |
| `giftEvent` | `jewels` | `authorChannelId`, `giftDetails`: `jewelsAmount`, `giftName`, `giftUrl`, `altText`, `comboCount` | One alert per message ID after the combo is quiet; owner's gifts are ignored. |
| `YouTube textMessageEvent` | `streak` | platform, private author ID, display name, locally calculated streak | First message in a session, when the configured consecutive-session minimum is met. |

Jewels gifts, including a non-combo (`comboCount` 0), wait for one chat polling interval
plus five quiet seconds; every update of the same id restarts the wait. This allows the next
poll to bring a combo update. The first poll is silent, including later updates of ids seen
in that baseline. The final count is `max(comboCount, 1)`. The docs do not confirm whether
`jewelsAmount` is per gift or cumulative for a combo; Antena keeps the per-gift assumption,
so `{amount}` is `jewelsAmount × max(comboCount, 1)`. IDs already announced are remembered
for the life of the process, rather than using the bus's ten-minute duplicate window, so a
combo update that arrives after its alert is ignored. Missing or nonnumeric `jewelsAmount`
is ignored (finite numbers and nonblank numeric strings are accepted). A pending gift is
discarded and logged on application shutdown before its quiet window ends. Gifts count as
events and appear in the timeline and credits; they do not contribute to the euro-based
Super Chat metric and have no separate Jewels aggregate.

**`newSubscriberEvent` is not a valid YouTube live-chat type.** New channel subscribers
are detected separately by polling `subscriptions.list`, not through `liveChatMessages`.

## Welcome on first chat

| Chat source | Alert | Fields used | Notes |
| --- | --- | --- | --- |
| `Twitch chat` / `YouTube textMessageEvent` | `welcome` | platform, private author ID, display name | Once per session and platform/author; a prior archived chat gives the returning variation. |

`welcome` is on by default for a small community and can be disabled in **Alertas › Bienvenida**.
It uses a small, silent card; its built-in «Vuelve» variation and all other alert fields, voice,
actions and variations are editable. A `returning` condition selects first-time or returning
chatters. The first message counts even when it is a command or is hidden in a chat widget.
Owner and blocked-user messages never alert. Antena has no bot registry; add known bots to
**Filtros › Usuarios bloqueados**. Missing author IDs cannot be identified and do not alert.
The history uses archived `chatStats` (available for automatic sessions), so earlier chat before
those records existed is unknown. Manual sessions track presence in memory; a restart can repeat
one when no chat statistics exist. A burst is capped at five queued or paused alerts: later first
messages still count as presence but are not replayed. The system alert appears in history and
timeline but does not count as a support event or request thanks.

## Watch streaks

`streak` («Racha») is enabled by default in **Alertas**, with editable text, voice, actions,
variations, icon and standard preview/simulation. Its common variables are `{user}`,
`{platform}` and `{count}`; official Twitch notices also supply `{message}` and
`{channelPointsAwarded}`. It appears in history and the timeline as a system alert, without
support metrics or thanks. The streamer's own messages and blocked users never alert.

Twitch uses only its official `watch_streak` chat notification, never a locally calculated
Twitch streak. It requests `user:read:chat` when connecting; if an existing token lacks this
scope, the connection and other EventSub subscriptions still work, and **Conexiones › Twitch**
asks you to press «Volver a conectar» and authorize the new permission. A Twitch welcome is
based on the separate chat message; the official streak notice is independent, so both can
appear for the same person when Twitch sends both.

YouTube calculates the streak once, on the same first-message detection as welcome. Starting
with the current session, it counts immediately preceding **sessions archived by antena that
have YouTube chat statistics**, ordered by start time (id breaks ties); an eligible session
where this author did not write ends the streak. Archives with no YouTube chat statistics
are skipped, not treated as gaps. These are not necessarily every YouTube stream: statistics
are captured only in automatic sessions, and retention or missing older data limits history.
If a listed archive cannot be read, no streak is inferred from the incomplete index. Identity IDs
stay private. `youtube.streakAlert` defaults to true and `youtube.streakMinSessions` to 3
(including the current session, minimum 1), editable in **Conexiones › YouTube**. The main
**Alertas › Racha** switch disables streak alerts on both platforms.

For YouTube, an eligible enabled streak replaces welcome on that first message; below the
minimum or with either streak switch off, welcome behaves normally. Both share welcome's
five-pending-alert burst cap. The first message is consumed even if the alert is suppressed;
it is not replayed later in the session. In manual sessions this first-message presence is
in memory and may repeat after restart, as with welcome.

## Public YouTube subscriber alerts (polling)

While YouTube chat is listening, `subscriptions.list` reads public subscribers from the
connected account. The first read in a listening period is silent; later newly detected
subscribers enter the same alert queue as Twitch follows as `ytsub` («Nuevo suscriptor»),
with a name and an optional validated thumbnail. Missing or failed images do not replace
the configured icon/media or prevent the named alert. The follower registry deduplicates
these entries, so reconnect recovery does not replay them.

`youtube.subscriberPollSeconds` defaults to 120 seconds, accepts a minimum nonzero interval
of 60 seconds, and uses 0 to disable polling. Only public subscriptions can be identified;
results can be delayed or capped by the API. List pages and the account-total read share
the daily quota with chat. `quotaExceeded` stops this polling until the next listening
period; stale responses from an older period cannot stop or consume the new baseline.

When the OAuth account total grows by more than the public names found in that poll,
`ytsubcount` displays «+N suscriptores» / «nuevos en el canal». The total is read from
`channels.list(mine=true)` for the same connected account as the names, not the separate
channel-total poll (#132). The alert is on by default; disable it with
`youtube.subscriberCountAlert` in **Connections › YouTube**. It is a system alert, so it
adds no follower metric, goal increment, latest/ticker entry, credit or extra thanks record.
The existing anonymous registry estimate still feeds thanks independently.

The generic alert is delayed by the polling interval and is a net estimate: subscriptions
may be private, the API can cap the names, and unsubscribes can cancel growth. It needs
visible exact counts below 1,000 on both sides; missing/hidden counts and totals at or
above 1,000 do not alert because YouTube rounds them. The baseline is silent, and recovery
up to the listening period's previous high does not alert again. Goal totals remain
separate (#132), and a named subscriber event cannot increment a different configured channel.

## Followers gained while offline

The local registry in `data/followers.json` records follower ID, name, follow date,
source (`offline` or `live`) and thanked state. Startup and reconnect synchronization
recover entries without replaying alerts. The first synchronization establishes a
baseline, not a list of everyone who followed before antena was installed. Live Twitch
follows and recovered entries are deduplicated by ID, or case-insensitive name if no ID
is available.

| Platform | Reader | Bounded history |
| --- | --- | --- |
| Twitch | `GET /helix/channels/followers`, using `followed_at` | Up to ten pages of 100 per sync; an incomplete backlog stays `partial` without advancing the checkpoint. |
| YouTube | OAuth `subscriptions.list`, `myRecentSubscribers=true`, `part=snippet,subscriberSnippet` | Public subscribers only; up to twenty pages of 50 for the baseline, four pages on later syncs. The API may impose its own limit. |

YouTube requires the channel's account to be connected. Dates come from
`snippet.publishedAt` when available; missing dates remain unknown. Unknown subscribers
with older dates are learned silently rather than counted as new. The anonymous count
uses the same OAuth account's `channels.list(mine=true)` total: `max(0, total growth − new
names)`. This is a **net estimate**, not an exact count of private new subscribers:
unsubscribes can cancel out new subscriptions, and YouTube rounds totals from 1,000.
Missing totals do not produce an anonymous count; a falling total never deletes records.

`GET /api/followers` lists entries, anonymous counts and sync status; `?pending=true`
filters thanked records out. `POST /api/followers/thank` accepts `{ "ids": ["<id>"] }`
or `{ "all": true }`; `all` includes anonymous counts and entries without an ID. Invalid
bodies return 400 without changes; an unreadable registry rejects thank updates with 503.
An additive selective form, `{ "entries": [{ "platform": "twitch", "id": "<id>" },
{ "platform": "youtube", "name": "<name>" }], "anonymous": ["<at>"] }`, targets
platform/id pairs, platform/name pairs only for ID-less entries, and anonymous YouTube
records by timestamp (`null` is allowed for an unknown timestamp). Non-null timestamps must
exactly match their canonical ISO form, such as `2026-01-01T00:00:00.000Z`; invalid dates
return 400 without changes. Either list may be omitted. Add `"onlyShown": true` to require
every selected entry and anonymous record to remain in the current widget selection; if any
is no longer selected, or a selection also matches a hidden pending record with the same
identity (for example duplicates in a hand-edited file), the entire request returns 409
without changes. The panel uses this
guard for both individual and bulk actions. `?pending=true&shown=true` also returns the exact
records selected for the widget. The
`/widget/thanks` layer displays pending offline entries one at a time and optionally a final
anonymous count; its window and platforms use saved settings. Unknown dates are included,
and with no archived session the last-stream window has no cutoff. The panel's individual
and confirmed bulk actions apply immediately; bulk marks exactly the widget selection.
Recovered followers are never replayed as on-screen alerts or sent to chat.

Known limits: the checkpoint is per platform, not per account, so use the same connected
account for consistent history. Strict timestamp checkpoints can miss Twitch follows in
the checkpoint's same second. A bounded or private subscriber list is not a complete
historical record.

## Manual check

With the [Twitch CLI](https://dev.twitch.tv/docs/cli/) against a local EventSub WebSocket, or
with real events on stream: `twitch event trigger channel.follow`, `channel.subscribe`,
`channel.subscription.gift`, `channel.cheer`, `channel.raid` and
`channel.channel_points_custom_reward_redemption.add`, and check each alert on the overlay.
