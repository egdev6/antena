// Tipos del estado (/api/state) y de las respuestas que usa la interfaz React (#74).
// Espejo del servidor (src/server.mjs y módulos): campos opcionales salvo lo que el
// servidor garantiza. Sin `any` en la API pública.

// ---------- comunes ----------
export type Platform = 'twitch' | 'youtube';
export type Destination = 'twitch' | 'youtube' | 'both';

/** Resultado de un envío por plataforma (chat, timers, atajos…). */
export interface SendResult { ok?: boolean; kind?: string; error?: string; [k: string]: unknown }
export interface ErrorItem { message?: string; error?: string; [k: string]: unknown }

// ---------- mensajes de chat ----------
export interface ChatPart { e?: string; t?: string; alt?: string; [k: string]: unknown }
export interface ChatMessage {
  id: string;
  at: string | number;
  platform: string;
  user: string;
  text: string;
  login?: string;
  color?: string;
  parts?: ChatPart[];
  owner?: boolean;
  mod?: boolean;
  member?: boolean;
  highlighted?: boolean;
  command?: boolean;
  used?: boolean;
  /** Echo of a scheduled message (server-tagged). */
  timer?: boolean;
  [k: string]: unknown;
}
export interface ChatSendResult { sent?: Record<string, unknown>; errors?: Record<string, string>; [k: string]: unknown }

// ---------- alertas ----------
export interface AlertAction {
  kind: string;
  delaySec?: number;
  scene?: string;
  layer?: string;
  hideLayer?: string;
  toggleLayer?: string;
  effect?: string;
  command?: string;
  event?: string;
  amount?: number;
  text?: string;
  destination?: string;
  seconds?: number;
  returnAfterSec?: number;
  [k: string]: unknown;
}
export interface AlertConditions {
  minAmount?: number | string;
  maxAmount?: number | string;
  tier?: string;
  users?: string;
  messageContains?: string;
  returning?: '' | 'true' | 'false';
  chance?: number;
  [k: string]: unknown;
}
export interface AlertVariation {
  id: string;
  name: string;
  enabled?: boolean;
  conditions: AlertConditions;
  overrides?: Partial<AlertConfig>;
  [k: string]: unknown;
}
export interface AlertConfig {
  enabled?: boolean;
  layout?: 'card' | 'media' | 'mixed';
  cardX?: number; cardY?: number;
  bgX?: number; bgY?: number;
  media?: string;
  sound?: string;
  soundVolume?: number;
  durationMode?: 'media' | 'fixed';
  durationMs?: number;
  textDelayMs?: number;
  title?: string;
  text?: string;
  sub?: string;
  minAmount?: number;
  textX?: number;
  textY?: number;
  textWidth?: number;
  fontSize?: number;
  textAlign?: string;
  textColor?: string;
  accentColor?: string;
  ttsEnabled?: boolean;
  ttsTemplate?: string;
  ttsMinAmount?: number;
  actions?: AlertAction[];
  animIn?: string;
  animOut?: string;
  mediaSize?: number;
  mediaVolume?: number;
  css?: string;
  variations?: AlertVariation[];
  [k: string]: unknown;
}
export interface AlertType { label: string; icon: string; platform?: string; [k: string]: unknown }

// ---------- comandos, mensajes programados y atajos ----------
export interface CommandConfig {
  id: string;
  trigger: string;
  title?: string;
  text?: string;
  sub?: string;
  outputMode?: 'alert' | 'chat';
  chatReply?: string;
  enabled?: boolean;
  permission?: string;
  platforms?: string[];
  cooldownSec?: number;
  userCooldownSec?: number;
  actions?: AlertAction[];
  [k: string]: unknown;
}
export interface TimerRuntime {
  nextInSec?: number;
  blockedBy?: string;
  lines?: number;
  runs?: number;
  lastRunAt?: string | number;
  platforms?: Record<string, SendResult>;
  warnings?: { message: string }[];
  lastError?: string;
  [k: string]: unknown;
}
export interface TimerConfig {
  id: string;
  name: string;
  message?: string;
  intervalMin?: number;
  minChatLines?: number;
  destination?: Destination;
  onlyWhenLive?: boolean;
  announce?: boolean;
  announceColor?: string;
  showAlert?: boolean;
  enabled?: boolean;
  runtime?: TimerRuntime;
  [k: string]: unknown;
}
export interface ShortcutStep {
  kind: string;
  action?: string;
  arg?: string;
  delaySec?: number;
  scene?: string;
  layer?: string;
  text?: string;
  command?: string;
  event?: string;
  effect?: string;
  seconds?: number;
  [k: string]: unknown;
}
export interface ShortcutConfig { id: string; name: string; color?: string; steps: ShortcutStep[]; path?: string }

// ---------- widgets y objetivos (#128: cajas con barras por plataforma) ----------
export interface GoalBar { id: string; platform: 'twitch' | 'youtube'; metric: string; target: number; visible?: boolean; [k: string]: unknown }
export interface GoalConfig { id: string; title: string; visible?: boolean; showMetric?: boolean; css?: string; label?: string; showLabel?: boolean; showTitle?: boolean; bars: GoalBar[]; [k: string]: unknown }
export interface GoalValue extends GoalConfig { bars: (GoalBar & { value?: number | null; source?: 'channel' | 'session' })[] }
/** Sección de ajustes de un widget (chat, latest, ticker, credits): campos dinámicos. */
export type WidgetSection = Record<string, unknown>;
export interface ChatVariant extends WidgetSection { id: string; name: string }
export interface ThanksConfig extends WidgetSection {
  title: string; platforms: Platform[]; window: 'all' | 'lastStream' | 'days'; days: number;
  maxNames: number; intervalSec: number; showAnonymous: boolean; css: string;
}
export interface RotatorMessage { id: string; text: string }
export interface RotatorConfig extends WidgetSection {
  label: string; messages: RotatorMessage[]; intervalSec: number; durationSec: number; order: 'sequential' | 'random'; css: string;
}
export interface FollowerEntry { platform: Platform; id: string | null; name: string; followedAt: string | null; source: 'offline' | 'live'; thanked: boolean }
export interface AnonymousFollowers { at: string | null; count: number; thanked: boolean }
export interface FollowerSelection { entries: FollowerEntry[]; anonymous: AnonymousFollowers[] }
export interface FollowersList extends FollowerSelection { shown: FollowerSelection }
export interface ThanksSnapshot { names: { name: string; platform: Platform }[]; anonymous: number }
/** Chat preview in the real sources (GET/POST /api/chat/preview, SSE chatPreview). */
export interface ChatPreviewState { on: boolean; until: string | null }
/** Social bar profile (widgets.socials.items). */
export interface SocialProfile { id: string; platform: string; handle: string }
export interface SocialsConfig { label?: string; items?: SocialProfile[]; css?: string }
export type NowPlayingDesign = 'card' | 'vinyl' | 'strip';
export interface NowPlayingWidgetConfig extends WidgetSection {
  design: NowPlayingDesign; showAlbum: boolean; hidePaused: boolean; css: string;
}
export interface WidgetsConfig {
  goals?: GoalConfig[];
  chat?: WidgetSection;
  chatVariants?: ChatVariant[];
  latest?: WidgetSection;
  ticker?: WidgetSection;
  credits?: WidgetSection;
  thanks?: ThanksConfig;
  rotator?: RotatorConfig;
  socials?: SocialsConfig;
  nowPlaying?: NowPlayingWidgetConfig;
  interview?: { css: string };
  [k: string]: unknown;
}
/** Estado que consumen los widgets (engine.widgetState()). */
export interface WidgetState {
  chat: ChatMessage[];
  widgets?: WidgetsConfig;
  goals: GoalValue[];
  thanks?: ThanksSnapshot;
  totals: Record<string, number>;
  [k: string]: unknown;
}

// ---------- configuración (store.publicConfig()) ----------
export interface PrompterConfig {
  monitor?: string;
  micTrack?: string;
  fontSize?: number;
  chatLines?: number;
  hideCommands?: boolean;
  hideTimers?: boolean;
  autoSwitch?: boolean;
  mirror?: boolean;
  css?: string;
  [k: string]: unknown;
}
export interface ChatConfig { sendTo?: Destination; twitchChannel?: string; [k: string]: unknown }
export interface OverlayConfig { css?: string; volume?: number; queueMax?: number; [k: string]: unknown }
export interface MeldConfig { enabled?: boolean; url?: string; [k: string]: unknown }
export interface TtsConfig { enabled?: boolean; voice?: string; rate?: number; pitch?: number; volume?: number; maxChars?: number; [k: string]: unknown }
export interface FiltersConfig {
  enabled?: boolean;
  blockedWords?: string[];
  replaceWith?: string;
  blockedUsers?: string[];
  blockLinks?: boolean;
  maxMessageLength?: number;
  [k: string]: unknown;
}
export interface TwitchConfig { clientId?: string; [k: string]: unknown }
export type NowPlayingSource = 'off' | 'musicbee' | 'spotify';
export interface NowPlayingConfig { source: NowPlayingSource; mbxhubUrl: string }
export interface YoutubeConfig {
  apiKey?: string;
  channelId?: string;
  video?: string;
  pollSeconds?: number;
  subscriberPollSeconds?: number;
  subscriberCountAlert?: boolean;
  streakAlert?: boolean;
  streakMinSessions?: number;
  clientId?: string;
  clientSecret?: string;
  [k: string]: unknown;
}
export type DockModuleId = 'stream' | 'alerts' | 'marks' | 'scenes' | 'teleprompter' | 'credits' | 'audio' | 'questions' | 'tierlist' | 'giveaway' | 'shortcuts' | 'interview';
export type DockLayout = 'auto' | 'tabs' | 'columns' | 'split-v' | 'split-h';
export interface DockZone { id: string; label: string; modules: DockModuleId[] }
export interface DockConfig { modules: { id: DockModuleId; enabled: boolean }[]; layout: DockLayout; zones: DockZone[] }

export interface SavedThemeSummary { id: string; name: string; active: boolean; avatar?: { image?: string; color?: string } }
export interface Config {
  configVersion?: number;
  themes?: { activeId: string; saved: SavedThemeSummary[] };
  customOverlayCss?: Record<string, string>;
  alerts: Record<string, AlertConfig>;
  commands: CommandConfig[];
  timers: TimerConfig[];
  shortcuts: ShortcutConfig[];
  dock?: DockConfig;
  widgets: WidgetsConfig;
  prompter: PrompterConfig;
  chat: ChatConfig;
  overlay: OverlayConfig;
  meld: MeldConfig;
  program?: { kind?: 'meld' | 'obs'; autoSession?: boolean; recordOnStart?: boolean; cursorLogger?: { enabled?: boolean; folder?: string } };
  obs?: { url?: string; passwordSet?: boolean; [key: string]: unknown };
  panel: { onboardingDone?: boolean };
  tts: TtsConfig;
  filters: FiltersConfig;
  twitch: TwitchConfig;
  nowPlaying?: NowPlayingConfig;
  spotify?: { clientId?: string };
  discord?: { enabled?: boolean; webhookUrl?: string; webhookUrlSet?: boolean; emojiTwitch?: string; emojiYoutube?: string };
  scheduleCalendar?: { enabled?: boolean; url?: string; token?: string; tokenSet?: boolean };
  youtube: YoutubeConfig;
  [key: string]: unknown;
}

// ---------- estado de conexiones ----------
export interface TwitchStatus {
  state?: string;
  user?: string;
  channel?: string;
  device?: { url: string; code: string } | null;
  subscriptions?: string[];
  streakWarning?: string | null;
  errors?: string[];
  [k: string]: unknown;
}
export interface YoutubeStatus {
  state?: string;
  title?: string;
  polls?: number;
  notice?: string;
  retryAt?: string | number;
  account?: string;
  liveChatId?: string;
  errors?: string[];
  [k: string]: unknown;
}
export interface MeldStatus { state?: string; streaming?: boolean; streamingKnown?: boolean; recording?: boolean; recordingKnown?: boolean; recordingWarning?: string | null; error?: string; [k: string]: unknown }
export interface PersistenceState { dirty?: Record<string, boolean>; pending?: Record<string, number>; [k: string]: unknown }
export interface PauseState { paused?: boolean; held?: number; [k: string]: unknown }
export interface NowPlayingStatus {
  source: NowPlayingSource;
  state: 'playing' | 'paused' | 'stopped' | 'idle';
  error: string | null;
  account: string | null;
}
export interface Status {
  twitch?: TwitchStatus;
  youtube?: YoutubeStatus;
  nowPlaying?: NowPlayingStatus;
  chat?: { state?: string; channel?: string; [k: string]: unknown };
  meld?: MeldStatus;
  program?: { kind?: 'meld' | 'obs'; capabilities?: string[] };
  overlays: number;
  pause?: PauseState;
  persistence?: PersistenceState;
  channelTotals?: Record<string, { value: number | null; at: string | null; error: string | null }>;
  followers?: Record<string, { status: string; error: string | null; lastSync: string | null; pending: number }>;
  sessionRecovery?: unknown;
  sessionArchive?: unknown;
  heldRecovery?: unknown;
  discord?: { state: string; sessionId: string | null };
  scheduleCalendar?: { state: string };
  cursorLogger?: { state: string; file?: string };
}

// ---------- Meld ----------
export interface MeldScene { id: string; name: string; current?: boolean; layers: MeldLayer[]; [k: string]: unknown }
export interface MeldLayer { id: string; name: string; visible?: boolean; url?: string; [k: string]: unknown }
/** Pista de audio de Meld: `gain` es el volumen real (0–1) que informa gainUpdated, o null
 *  mientras Meld no lo diga; `parent` es la capa/escena a la que pertenece (null = global). */
export interface MeldTrack { id: string; name: string; muted?: boolean; gain?: number | null; parent?: string | null; [k: string]: unknown }
export interface MeldSession {
  scenes: MeldScene[];
  tracks: MeldTrack[];
  streaming?: boolean;
  recording?: boolean;
  [k: string]: unknown;
}
export interface Meld { session?: MeldSession | null; commands?: string[]; events?: string[]; [k: string]: unknown }

// ---------- interactivos (preguntas, tier list, sorteo) ----------
export interface Question { id: string; at: string | number; platform: string; user: string; text: string; status: string; [k: string]: unknown }
export interface TierListTier { id?: string; label: string; color: string; voteText?: string; [k: string]: unknown }
export interface TierListItem { id: string; label: string; [k: string]: unknown }
export interface TierList {
  id: string;
  title: string;
  items: TierListItem[];
  tiers: TierListTier[];
  placements: Record<string, string>;
  [k: string]: unknown;
}
export interface VoteSummary {
  listId?: string;
  item?: TierListItem | null;
  total: number;
  counts: Record<string, number>;
  endsAt?: string | number | null;
  winner?: string | null;
  [k: string]: unknown;
}
export interface GiveawayEntry { user: string; member?: boolean; platform?: string; [k: string]: unknown }
export interface GiveawayWinner { user: string; at: string | number; platform?: string; [k: string]: unknown }
export interface GiveawayHistory { at: string | number; title?: string; prize?: string; winner: string; entries: number; [k: string]: unknown }
export interface GiveawayState {
  open: boolean;
  count: number;
  entries: GiveawayEntry[];
  winners: GiveawayWinner[];
  history?: GiveawayHistory[];
  [k: string]: unknown;
}
/** Ajustes de preguntas, tier list y sorteo: secciones dinámicas (IxField accede por nombre). */
export type InteractiveConfig = Record<string, Record<string, unknown>>;
export interface Interactive {
  questions: { list: Question[]; pending: number; current: Question | null };
  tierlists?: TierList[];
  shownTierlist?: string | null;
  vote: VoteSummary | null;
  giveaway: GiveawayState;
  config: InteractiveConfig;
  [k: string]: unknown;
}

// ---------- cronología e historial ----------
export interface TimelineItem {
  id: string;
  kind: string;
  at: string | number;
  offset: number;
  type?: string;
  user?: string;
  sub?: string;
  text?: string;
  label?: string;
  platform?: string;
  amount?: number;
  message?: string;
  done?: boolean;
  twitchError?: string;
  twitchMarker?: boolean;
  variation?: { name: string } | null;
  [k: string]: unknown;
}
export interface Timeline {
  items: TimelineItem[];
  pending: number;
  startedAt?: string | number | null;
  title?: string;
  endedAt?: string;
  limit?: number;
  capped?: boolean;
}
export interface HistoryItem {
  id: string;
  at: string | number;
  type: string;
  text?: string;
  sub?: string;
  variation?: { name: string } | null;
  [k: string]: unknown;
}

// ---------- resto del estado ----------
export interface MediaItem { name: string; kind: 'video' | 'image' | 'audio'; size?: number; [k: string]: unknown }
export interface Metric { label: string; [k: string]: unknown }
export interface Access { lan?: boolean; urls?: string[]; [k: string]: unknown }
export interface UploadResult { name: string; media: MediaItem[]; [k: string]: unknown }
export interface SessionSummary { startedAt?: string | number; title?: string; totals?: Record<string, number>; eventCount?: number; [k: string]: unknown }
export interface SessionList { past?: { id: string; startedAt?: string | number; title?: string; events?: number }[]; [k: string]: unknown }

// ---------- overlays propios (src/custom-overlays.mjs) ----------
/** Capa creada por el usuario o el agente (MCP): HTML, CSS y JS propios en /custom/<id>. */
export interface CustomOverlay {
  id: string; name: string; html: string; css: string; js: string; width: number; height: number; transparent: boolean; updatedAt: number;
  // S11: tipos de acción que el overlay PIDE y los que el usuario APROBÓ en el panel. Opcionales
  // porque un overlay guardado antes de S11 no los trae (el servidor los normaliza al leerlo).
  requestedPermissions?: string[]; permissions?: string[];
  approvedAt?: number; approvedUpdatedAt?: number;
  // #344: declared settings fields and their values (the server normalizes old overlays to [] / {}).
  fields?: CustomOverlayField[]; values?: Record<string, unknown>;
}
export interface CustomOverlayField {
  key: string; label: string; type: 'text' | 'number' | 'toggle' | 'select' | 'color' | 'list' | 'media';
  default?: unknown; options?: string[]; min?: number; max?: number; step?: number;
}

// ---------- récord de espectadores (src/viewers.mjs) ----------
export interface ViewerSettings { enabled: boolean; pollSec: number; minViewers: number; confirmPolls: number; minStep: number; minStepPct: number; cooldownMin: number; warmupMin: number; alertFirst: boolean }
export interface ViewerPlatform { live: boolean; off: boolean; current: number | null; peak: number; record: number; liveSince: string | null; pending: boolean; alerts: number; lastAlertAt: string | null; lastAlertValue: number | null; nextAt: number; updatedAt: string | null; error: string | null }
export interface ViewersState { settings: ViewerSettings; platforms: Record<'twitch' | 'youtube', ViewerPlatform> }
// ---------- teleprompter (src/teleprompter.mjs) ----------
export interface TpBlock { id: string; title: string; text: string }
export interface TpScript { id: string; title: string }
export interface TpToken { w?: string; i?: number; note?: string; at?: number; br?: number; ms?: number; text?: string; free?: boolean; box?: [number, number, number, number] }
/** Timed pause: [CALLA 2,4 s: text]. `block` is the index of the block it is written in. */
export interface TpPause { at: number; ms: number | null; text: string; block: number; free?: boolean }
export interface TpSettings { wpm: number; size: number; mirror: boolean; line: boolean; pauseAtNotes: boolean; countdownSec: number; lookSec: number; monitor?: string }
export interface TpCompiledBlock { id: string; title: string; text: string; start: number; words: number; tokens: TpToken[] }
export interface TpCompiled { id: string | null; title: string; total: number; notes: number[]; pauses?: TpPause[]; blocks: TpCompiledBlock[] }
export interface TeleprompterState {
  settings: TpSettings;
  activeId: string | null;
  scripts: TpScript[];
  script: TpCompiled;
  playback: { playing: boolean; anchorWord: number; anchorAt: number; position: number; block: number; serverNow: number;
    /** Only in scripts with timed pauses: index of the next one, and the one running now. */
    nextPause?: number | null; pause?: { index: number; startedAt: number; endsAt: number | null; held: boolean; free?: boolean } };
}

// ---------- Apariencia: tema de pantalla (src/theme.mjs) ----------
export interface Theme {
  accent: string; accentSoft: string; text: string; textSoft: string; muted: string;
  surface: string; surfaceOpacity: number; surfaceStyle: 'gradient' | 'solid' | 'glass'; border: string; borderWidth: number; glow: number;
  platformAccent: boolean; twitchColor: string; youtubeColor: string;
  fontDisplay: string; fontBody: string; textScale: number; uppercase: boolean; outline: boolean;
  iconStroke: 'thin' | 'normal' | 'bold'; iconColor: string; tileShape: 'square' | 'round' | 'none'; platformBadge: 'text' | 'logo' | 'none'; icons: Record<string, string>;
  round: number; alertWidth: number; alertScale: number; tilt: boolean; reflection: boolean; decorations: boolean; timerBar: boolean;
  position: 'top' | 'center' | 'bottom'; align: 'left' | 'center' | 'right'; offsetX: number; offsetY: number; animation: '3d' | 'slide' | 'fade' | 'pop' | 'none';
  sound: string; soundVolume: number; version?: string;
}
export interface ThemeInfo {
  theme: Theme; defaults: Theme; presets: { id: string; label: string; theme: Partial<Theme> }[];
  fonts: { id: string; label: string; css: string }[]; icons: string[]; sounds: string[]; images: string[];
}

/** Saved rendering fingerprint and media dependency, independent of UI drafts. */
export interface AlertPreview { version: string; media: string }

/** Respuesta de GET /api/state (src/server.mjs). */
export interface AppState {
  config: Config;
  types: Record<string, AlertType>;
  defaults: Record<string, AlertConfig>;
  lookDefaults: Partial<AlertConfig>;
  fields?: unknown;
  conditionDefaults: AlertConditions;
  commandDefaults: Partial<CommandConfig>;
  samples: Record<string, Record<string, string>>;
  status: Status;
  history: HistoryItem[];
  media: MediaItem[];
  metrics: Record<string, Metric>;
  meld: Meld;
  widgets: WidgetState;
  access: Access;
  widgetNames?: string[];
  timers: TimerConfig[];
  timerDefaults: Partial<TimerConfig>;
  announceColors?: unknown;
  interactive: Interactive;
  viewers?: ViewersState;
  teleprompter?: TeleprompterState;
  theme?: Theme;
  alertPreviews?: Record<string, AlertPreview>;
  customOverlays?: CustomOverlay[];
}

/** Presenter view of the live interview (GET /api/interview-control, SSE `interviewControl`): carries private notes. */
export interface InterviewStep { id: string; question: string; notes?: string; round: string; media: string | null }
export interface InterviewControl {
  active: boolean; interviewId: string; title: string; guest: string;
  progress: { index: number; total: number }; mediaHidden: boolean;
  current: InterviewStep | null; next: InterviewStep | null;
  items: { id: string; question: string; round: string; media: string | null; current: boolean }[];
}

/** Pestañas del prompter y estado del prompter (/api/prompter). */
export interface PrompterState { tab?: string; at?: number; [k: string]: unknown }

// ---------- eventos SSE (contrato único, src/events.mjs) ----------
export interface ChatResult { origin?: { kind?: string; type?: string; trigger?: string } | null; platforms?: Record<string, SendResult>; [k: string]: unknown }
/** Payload de cada evento del bus: mapea el nombre del evento con su tipo. */
export interface LiveEvents {
  status: Status;
  persistence: PersistenceState;
  pause: PauseState;
  history: HistoryItem[];
  interactive: Interactive;
  timers: TimerConfig[];
  meld: MeldSession;
  widgets: WidgetState;
  chat: ChatMessage;
  chatDelete: { id: string };
  chatResult: ChatResult;
  chatPreview: ChatPreviewState;
  chatClear: { login: string };
  timeline: Timeline;
  prompter: PrompterState;
  interviewControl: InterviewControl;
  config: Partial<Config>;
  viewers: ViewersState;
  teleprompter: TeleprompterState;
  theme: Theme & { alertPreviews?: Record<string, AlertPreview> };
  /** Lista completa de overlays propios: sustituye la anterior en cada cambio (panel). */
  customOverlays: CustomOverlay[];
  customOverlayCss: Record<string, string>;
  gap: unknown;
  /** Evento solo de cliente: fallos de fetch/config que el propio Live emite. */
  error: Error;
}
export type LiveEventName = keyof LiveEvents;
