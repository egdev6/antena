// Esquema de la configuración (#106 y #118), sin dependencias de la app. Describe tipos, rangos
// y valores permitidos de las hojas de DEFAULT_CONFIG (src/store.mjs), incluidas las secciones
// estructurales (alerts, commands, timers, shortcuts, interactive, filters) desde #118.
// Política de claves desconocidas: se ACEPTAN tal cual (llegan antes que su default,
// p. ej. prompter.monitor de #61); solo se avisan una vez por ruta en el registro.
// El 400 queda para tipos, rangos y enums inválidos de campos conocidos.
// Fuentes de los enums y rangos (contrato del motor, no del slider de la UI):
// - TIMER_DESTINATIONS y ANNOUNCE_COLORS: src/timers.mjs (exportadas).
// - Permisos: los que entiende canUse (src/commands.mjs:16-22); mismo enum documentado en el MCP (src/mcp.mjs, CMD_HELP).
// - Kinds de acción: src/actions.mjs, los despachados por Engine.#execAction y los pasos de atajo.
// Rangos: solo mínimos con significado real; el motor recorta intervalMin con Math.max(1, …)
// (src/timers.mjs:158), así que el mínimo 1 es su contrato. Los topes de los sliders de la UI
// no son contrato: fontSize, mediaSize, textWidth, minLength, maxPerUser, memberLuck o
// rollSeconds aceptan cualquier valor por encima del mínimo.
import { isDeepStrictEqual } from 'node:util';
import { ACTION_KINDS } from './actions.mjs';
import { TIMER_DESTINATIONS, ANNOUNCE_COLORS, DEFAULT_TIMER } from './timers.mjs';
import { DEFAULT_ALERTS, DEFAULT_COMMAND } from './alerts.mjs';
import { PLATFORM_METRICS } from './goals.mjs';
import { TELEPROMPTER_SCRIPTS_MAX_BYTES, VIDEO_SCRIPT_FORMAT, VIDEO_BLOCK_TYPES, VIDEO_TRANSITIONS, VIDEO_PANEL_TEMPLATES,
  teleprompterScriptsSize, videoScriptError } from './teleprompter.mjs';
import { INTERVIEWS_MAX_BYTES, INTERVIEWS_MAX_ITEMS } from './interviews.mjs';
import { CUSTOM_OVERLAY_MAX_BYTES, CUSTOM_OVERLAYS_MAX_ITEMS, CUSTOM_OVERLAYS_MAX_BYTES, CUSTOM_OVERLAY_ID } from './custom-overlays.mjs';
import { LOOK_SECTIONS } from './theme-looks.mjs';
import { THEME_RULES, THEME_RANGES, themeFieldError, themeIconError, keepValidIcons } from './theme.mjs';
import { DOCK_LAYOUTS } from './dock-layout.mjs';
import { validScheduleCalendarUrl, SCHEDULE_CALENDAR_URL_ERROR } from './schedule-calendar.mjs';
import { validCursorLoggerFolder } from './cursor-logger.mjs';
import { NOW_PLAYING_SOURCES, validMbxhubUrl } from './now-playing.mjs';
// #130: animaciones de los mensajes del chat en pantalla, las mismas para entrar y para salir;
// fuente única compartida con el widget y el panel.
import { CHAT_ANIMS } from '../public/widgets/chat-anims.js';
import { SOCIAL_LOGOS } from '../public/social-icons.js';

// ---------- constructores de nodos ----------
const num = o => ({ kind: 'num', ...o });
const str = { kind: 'str' };
const bool = { kind: 'bool' };
const en = values => ({ kind: 'enum', values });
const arrStr = values => ({ kind: 'arrStr', values });
// Support types offered by «Últimos» and the ticker (the groups mirror session.latest()).
const SUPPORT_TYPES = ['follow', 'sub', 'cheer', 'raid', 'superchat', 'member', 'any'];
const list = (item, o = {}) => ({ kind: 'list', item, ...o });   // lista de objetos con esquema por elemento

// Estructura de configuración; la validación del guion completo también usa videoScriptError.
const TELEPROMPTER_SCRIPTS = list({
  id: str, title: str, formato: en([VIDEO_SCRIPT_FORMAT]),
  blocks: list({
    id: str, title: str, text: str, tipo: en(VIDEO_BLOCK_TYPES), diapositiva: str,
    paneles: list({ plantilla: en(VIDEO_PANEL_TEMPLATES), clave: str, contenido: { kind: 'struct', type: 'object' } }),
    transicion: en(VIDEO_TRANSITIONS),
  }),
}, { maxItems: 50, maxBytes: TELEPROMPTER_SCRIPTS_MAX_BYTES });

// Objetivos por plataforma (#128): cada objetivo es una caja con barras. La métrica válida
// de una barra depende de su plataforma (src/goals.mjs); la comprobación cruzada va en el
// kind «goalBar» de checkNode porque el resto del esquema valida hojas de forma aislada.
const GOAL_METRICS = ['follows', 'subs', 'bits', 'raids', 'subscribers', 'superchats', 'members', 'events'];
// kind «crossBar»: esquema de barra con comprobación cruzada plataforma↔métrica; el resto
// del esquema valida hojas de forma aislada, así que la dependencia va aparte (checkNode).
const GOAL_BAR = { kind: 'crossBar', fields: {
  id: str, platform: en(Object.keys(PLATFORM_METRICS)), metric: en(GOAL_METRICS),
  target: num({ int: true, min: 1, max: 1000000 }), visible: bool,
} };
/** Esquema de los elementos de una lista: soporta nodos «crossBar» (usar sus fields). */
const itemSchemaOf = node => (node?.item && node.item.kind === 'crossBar' ? node.item.fields : node?.item);
/** Comprobación cruzada de una barra: la métrica debe ser contable en su plataforma. */
function crossCheckBar(value, path, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  if (value.platform === undefined || value.metric === undefined) return;   // lo cubre el enum del campo
  const validas = PLATFORM_METRICS[value.platform];
  if (validas && !validas.includes(value.metric)) errors.push({ path, message: `${path}: la métrica «${value.metric}» no se cuenta en ${value.platform} (válidas: ${validas.join(', ')})` });
}
const GOAL_BOX = {
  id: str, title: str, visible: bool, showMetric: bool, css: str,
  label: str, showLabel: bool, showTitle: bool,   // cabecera (O1.3): ausentes = «Objetivo» y ambos visibles
  bars: list(GOAL_BAR),
};
// Chat predeterminado y variantes comparten exactamente las mismas reglas por campo.
const CHAT_FIELDS = {
  platforms: arrStr(['twitch', 'youtube']),
  maxMessages: num({ int: true, min: 1, max: 200 }),
  fadeAfterSec: num({ min: 0, max: 600 }),
  fontSize: num({ min: 8, max: 80 }),
  hideCommands: bool, hideOwner: bool, hideTimers: { ...bool, optional: true, rejectNull: true },
  showPlatform: bool, reverse: bool, animIn: en(CHAT_ANIMS), animOut: en(CHAT_ANIMS),
  layout: en(['vertical', 'horizontal']), css: str,
};
const CHAT_VARIANTS = list({ id: str, name: str, ...CHAT_FIELDS });
const THANKS_FIELDS = {
  title: str, platforms: arrStr(['twitch', 'youtube']), window: en(['all', 'lastStream', 'days']),
  days: num({ int: true, min: 1, max: 3650 }), maxNames: num({ int: true, min: 1, max: 1000 }),
  intervalSec: num({ int: true, min: 1, max: 3600 }), showAnonymous: bool, css: str,
};

// Social bar: ordered profiles (brand icon + nick), optional label. Platforms = the logo set.
const SOCIALS_FIELDS = {
  label: str, items: list({ id: str, platform: en(Object.keys(SOCIAL_LOGOS)), handle: str }, { maxItems: 12 }), css: str,
};

// Rotating on-screen messages: ordered list, cadence (start to start) and visible time.
const ROTATOR_FIELDS = {
  label: str, messages: list({ id: str, text: str }, { maxItems: 50 }),
  intervalSec: num({ int: true, min: 5, max: 3600 }), durationSec: num({ int: true, min: 1, max: 3600 }),
  order: en(['sequential', 'random']), css: str,
};

/** Mismo slug y reserva para CRUD y escrituras genéricas. */
export function chatVariantId(name, variants) {
  const slug = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'variante';
  const used = new Set(['default', ...variants.map(v => v?.id)]);
  let id = slug;
  for (let n = 2; used.has(id); n++) id = `${slug}-${n}`;
  return id;
}

// ---------- enums compartidos (fuentes citadas arriba) ----------
const PERMISOS = ['everyone', 'members', 'vips', 'mods', 'broadcaster'];   // canUse (src/commands.mjs:16)
// Lista única para acciones del motor, permisos de overlays, atajos y enum del MCP.
const ACCION_KINDS = ACTION_KINDS;
const PASO_KINDS = ['builtin', ...ACCION_KINDS];   // cleanSteps de src/routes/shortcuts.mjs

// ---------- hojas de alerta (ALERT_FIELDS, src/alerts.mjs) ----------
// Campos de acción de Meld/chat/voz; los que dependen de Meld (scene, layer, effect…) quedan
// sin validar salvo el tipo: la referencia válida la comprueba el motor en vivo.
const accionItem = {
  // kind es un discriminador con efecto en vivo: un kind desconocido se CONSERVA al cargar
  // (con aviso) para que el motor siga fallando con «Acción desconocida» (src/engine.mjs:520)
  // en vez de convertir la acción en otra cosa válida (p. ej. scene cambiaría de escena).
  kind: { ...en(ACCION_KINDS), keepInvalid: true }, destination: en(TIMER_DESTINATIONS),
  text: str, scene: str, layer: str, effect: str, command: str, event: str,
  amount: num({ min: 0 }), returnAfterSec: num({ min: 0 }), seconds: num({ min: 0 }), delaySec: num({ min: 0 }),
};
const condiciones = {
  minAmount: str, maxAmount: str, tier: str, users: str, messageContains: str,   // DEFAULT_CONDITIONS: strings ('' = sin condición)
  chance: num({ min: 0 }),
};
const hojasAlerta = {
  enabled: bool, title: str, text: str, sub: str,
  durationMs: num({ min: 0 }), minAmount: num({ min: 0 }),
  bgX: num({ min: -1920, max: 1920, def: 0 }), bgY: num({ min: -1080, max: 1080, def: 0 }),
  layout: en(['card', 'media', 'mixed']), cardX: num({ min: -1920, max: 1920 }), cardY: num({ min: -1080, max: 1080 }), media: str, mediaSize: num({ min: 0 }), mediaVolume: num({ min: 0, max: 100 }),
  sound: str, soundVolume: num({ min: 0, max: 100 }), durationMode: en(['fixed', 'media']), textDelayMs: num({ min: 0 }),
  textX: num({ min: 0, max: 100 }), textY: num({ min: 0, max: 100 }), textWidth: num({ min: 0 }),   // textX/Y: porcentajes reales
  textAlign: en(['left', 'center', 'right']), fontSize: num({ min: 0 }),
  textColor: str, accentColor: str,
  animIn: en(['pop', 'fade', 'slide', 'zoom', 'none']), animOut: en(['fade', 'slide', 'zoom', 'none']),
  css: str, ttsEnabled: bool, ttsTemplate: str, ttsMinAmount: num({ min: 0 }),
  actions: list(accionItem),
};
const variacionItem = {
  id: str, name: str, enabled: bool, conditions: condiciones,
  ...hojasAlerta,
};
// Las alertas conocidas: hojas de alerta más sus variaciones (que a su vez llevan hojas y acciones).
const alertaItem = { ...hojasAlerta, variations: list(variacionItem) };
// «returning» solo tiene significado en Bienvenida: otras alertas conservan sus claves libres.
const bienvenidaItem = { ...hojasAlerta, variations: list({ ...variacionItem, conditions: { ...condiciones, returning: en(['', 'true', 'false']) } }) };
const comandoItem = {
  id: str, trigger: str, outputMode: en(['alert', 'chat']), chatReply: str,
  permission: en(PERMISOS), cooldownSec: num({ int: true, min: 0 }), userCooldownSec: num({ int: true, min: 0 }),
  platforms: arrStr(['twitch', 'youtube']),
  ...hojasAlerta,
};
const timerItem = {
  id: str, name: str, enabled: bool, message: str,
  intervalMin: num({ int: true, min: 1 }),   // el motor fuerza Math.max(1, …) (src/timers.mjs:158)
  minChatLines: num({ int: true, min: 0 }), announce: bool, announceColor: en(ANNOUNCE_COLORS),
  onlyWhenLive: bool, showAlert: bool, destination: en(TIMER_DESTINATIONS),
  ...hojasAlerta,
};
// Defaults por hoja de los elementos de lista (para el saneo al cargar: la hoja inválida de un
// elemento vuelve a su default sin borrar el elemento). Salen de DEFAULT_COMMAND (src/alerts.mjs)
// y DEFAULT_TIMER (src/timers.mjs), que comparten las hojas de alerta.
const conDefaults = (item, defaults) => Object.fromEntries(Object.entries(item).map(([k, n]) =>
  (n && n.kind !== undefined && defaults[k] !== undefined) ? [k, { ...n, def: structuredClone(defaults[k]) }] : [k, n]));
const COMANDO_ITEM = conDefaults(comandoItem, DEFAULT_COMMAND);
const TIMER_ITEM = conDefaults(timerItem, DEFAULT_TIMER);
// El kind de paso también es discriminador: lo ejecuta runShortcut por kind (src/routes/shortcuts.mjs).
const pasoItem = { kind: { ...en(PASO_KINDS), keepInvalid: true }, action: str, arg: str };   // action/arg concretos: los valida cleanSteps en vivo (SD, PROMPTER_TABS)
const atajoItem = { id: str, name: str, enabled: bool, steps: list(pasoItem, { maxItems: 20 }) };   // tope de cleanSteps: 20 pasos

// Defaults genéricos por kind, para hojas de lista sin plantilla (variaciones, pasos de atajo).
const defaultGenerico = node => {
  switch (node.kind) {
    case 'enum': return node.values[0];
    case 'bool': return false;
    case 'num': return node.def !== undefined ? node.def : (node.min !== undefined ? node.min : 0);
    case 'arrStr': return [];
    default: return '';
  }
};

// Apariencia (#151): las reglas viven en src/theme.mjs (THEME_RULES y themeFieldError) y aquí solo
// se envuelven, para que PUT /api/config, POST /api/config/set y la carga de config.json validen
// exactamente igual que cleanTheme. Los iconos se sanean entrada a entrada al cargar.
const THEME_SCHEMA = Object.fromEntries(Object.keys(THEME_RULES).map(k => [k, {
  kind: 'theme', key: k,
  ...(THEME_RANGES[k] ? { min: THEME_RANGES[k][0], max: THEME_RANGES[k][1] } : {}),
  ...(k === 'icons' ? { repair: keepValidIcons } : {}),
}]));

const CURSOR_LOGGER_SCHEMA = { enabled: { ...bool, rejectNull: true }, folder: { kind: 'cursorfolder' } };
const PROGRAM_SCHEMA = {
  kind: { ...en(['meld', 'obs']), rejectNull: true }, autoSession: bool, recordOnStart: { ...bool, rejectNull: true },
  cursorLogger: CURSOR_LOGGER_SCHEMA,
};
const OBS_SCHEMA = { url: { kind: 'wsurl' }, password: str, passwordSet: bool };
const NOW_PLAYING_SCHEMA = { source: { ...en(NOW_PLAYING_SOURCES), rejectNull: true }, mbxhubUrl: { kind: 'mbxhuburl' } };
const SPOTIFY_SCHEMA = { clientId: { ...str, rejectNull: true } };
const NOW_PLAYING_WIDGET_FIELDS = {
  design: { ...en(['card', 'vinyl', 'strip']), rejectNull: true },
  showAlbum: { ...bool, rejectNull: true }, hidePaused: { ...bool, rejectNull: true }, css: { ...str, rejectNull: true },
};
const NOW_PLAYING_SECTIONS = new Set([NOW_PLAYING_SCHEMA, SPOTIFY_SCHEMA, NOW_PLAYING_WIDGET_FIELDS]);

export const CONFIG_SCHEMA = {
  configVersion: num({ int: true, min: 0, rejectNull: true }),
  port: num({ int: true, min: 1, max: 65535 }),
  program: PROGRAM_SCHEMA,
  obs: OBS_SCHEMA,
  paused: bool,
  twitch: { clientId: str },
  discord: { enabled: { ...bool, rejectNull: true }, webhookUrl: str, webhookUrlSet: bool, emojiTwitch: str, emojiYoutube: str },
  scheduleCalendar: { enabled: { ...bool, rejectNull: true }, url: { kind: 'scheduleurl' }, token: str, tokenSet: bool },
  nowPlaying: NOW_PLAYING_SCHEMA,
  spotify: SPOTIFY_SCHEMA,
  youtube: {
    apiKey: str, channelId: str, video: str,
    pollSeconds: num({ int: true, min: 5, max: 60 }),   // la UI ya acota 5–60
    subscriberPollSeconds: num({ int: true, min: 0 }),  // 0 disables; positive values clamp to 60 s
    subscriberCountAlert: bool,
    streakAlert: bool, streakMinSessions: num({ int: true, min: 1 }),
    clientId: str, clientSecret: str, apiKeySet: bool, clientSecretSet: bool,
  },
  chat: { twitchChannel: str, sendTo: en(['twitch', 'youtube', 'both']) },
  overlay: {
    volume: num({ min: 0, max: 1 }),
    gapMs: num({ int: true, min: 0, max: 10000 }),
    css: str,
    queueMax: num({ int: true, min: 0, max: 500 }),     // 0 = sin tope (#66)
  },
  tts: {
    enabled: bool, voice: str,
    rate: num({ min: 0.5, max: 2 }),                    // slider de la UI: 0.5–2
    pitch: num({ min: 0, max: 2 }),
    volume: num({ min: 0, max: 1 }),
    maxChars: num({ int: true, min: 20, max: 2000 }),   // la UI ya acota desde 20
  },
  // Los nombres antiguos siguen validándose para que los clientes reciban el mismo error.
  meld: { enabled: bool, url: str, autoSession: bool, recordOnStart: { ...bool, rejectNull: true } },
  panel: { onboardingDone: bool },   // bienvenida del panel vista (relanzable desde General)
  access: { lan: bool, key: str },
  sessions: { retention: num({ int: true, min: 0, max: 1000 }) },
  alerts: Object.fromEntries(Object.keys(DEFAULT_ALERTS).map(k => [k, k === 'welcome' ? bienvenidaItem : alertaItem])),   // #118: known alerts; new keys are accepted with a warning
  commands: list(COMANDO_ITEM),
  timers: list(TIMER_ITEM),
  interactive: {
    questions: {
      enabled: bool, command: str, permission: en(PERMISOS),
      maxPerUser: num({ int: true, min: 1 }), minLength: num({ int: true, min: 0 }), maxLength: num({ int: true, min: 0 }),
      confirmInChat: bool, confirmText: str, showUser: bool, css: str,
    },
    tierlist: { acceptBare: bool, command: str, voteSeconds: num({ int: true, min: 0 }), css: str },   // 0 = la cierras tú
    giveaway: {
      command: str, title: str, prize: str, permission: en(PERMISOS),
      memberLuck: num({ int: true, min: 1 }), excludeWinners: bool, announceInChat: bool,
      openText: str, closeText: str, winnerText: str,
      meldConfetti: bool, rollSeconds: num({ int: true, min: 1 }), css: str,
    },
  },
  filters: {
    enabled: bool, blockedWords: arrStr(), blockedUsers: arrStr(),   // listas de textos libres, sin enum
    replaceWith: str, blockLinks: bool, maxMessageLength: num({ int: true, min: 0 }),
  },
  shortcuts: list(atajoItem),
  dock: {
    modules: list({ id: str, enabled: bool }), layout: en(DOCK_LAYOUTS),
    zones: list({ id: str, label: str, modules: arrStr() }),
  },
  // Overlays propios (src/custom-overlays.mjs): HTML/CSS/JS libre del usuario o del agente. Los
  // topes son los de CustomOverlays (CUSTOM_OVERLAYS_MAX_*) para que todo camino de escritura valide igual.
  customOverlays: list({
    id: str, name: str, html: str, css: str, js: str,
    width: num({ int: true, min: 16, max: 7680 }), height: num({ int: true, min: 16, max: 4320 }),
    transparent: bool, updatedAt: num({ min: 0 }),
    // S11: lo pedido por el agente y lo aprobado por el usuario. Las escrituras genéricas
    // (PUT /api/config, /api/config/set, cambiar_config) validan los tipos pero NUNCA cambian
    // `permissions`: CustomOverlays.replaceAll conserva las aprobaciones guardadas de ese id.
    requestedPermissions: arrStr(ACTION_KINDS), permissions: arrStr(ACTION_KINDS),
    approvedAt: num({ min: 0 }), approvedUpdatedAt: num({ min: 0 }),
  }, { maxItems: CUSTOM_OVERLAYS_MAX_ITEMS, maxBytes: CUSTOM_OVERLAYS_MAX_BYTES }),
  viewers: {
    enabled: bool, alertFirst: bool,
    pollSec: num({ int: true, min: 20, max: 600 }),
    minViewers: num({ int: true, min: 0 }), confirmPolls: num({ int: true, min: 1, max: 10 }),
    minStep: num({ int: true, min: 1 }), minStepPct: num({ min: 0, max: 100 }),
    cooldownMin: num({ min: 0, max: 240 }), warmupMin: num({ min: 0, max: 120 }),
    records: { twitch: num({ int: true, min: 0 }), youtube: num({ int: true, min: 0 }) },
  },
  theme: THEME_SCHEMA,   // Apariencia (src/theme.mjs): reglas compartidas con cleanTheme
  teleprompter: {
    activeId: str,
    wpm: num({ int: true, min: 60, max: 300 }), size: num({ min: 14, max: 72 }),
    mirror: bool, line: bool, pauseAtNotes: bool, countdownSec: num({ int: true, min: 0, max: 10 }), lookSec: num({ min: 0, max: 5 }), monitor: str,
    // Tope de tamaño total de los guiones (TELEPROMPTER_SCRIPTS_MAX_BYTES, src/teleprompter.mjs): por debajo
    // del límite de cuerpo de 2e6 bytes de readBody (src/server.mjs), así un PUT nunca truena por tamaño.
    scripts: TELEPROMPTER_SCRIPTS,
  },
  // Entrevistas (#276). Estructura y tipos; las reglas estrictas del paquete (URLs https, media de
  // media/, límites de texto) las aplica validateInterview (src/interviews.mjs) en la API y el MCP.
  interviews: {
    version: num({ int: true, min: 1, max: 1 }), activeId: str, activeItemId: str,
    items: list({
      id: str, title: str, version: num({ int: true, min: 1, max: 1 }),
      guest: { name: str, bio: str },
      rounds: list({
        id: str, title: str,
        items: list({
          id: str, question: str, notes: str, aprobado: bool,
          media: { type: en(['image', 'video', 'youtube', 'post']), file: str, url: str, startMinute: num({ int: true, min: 0 }), author: str, text: str, date: str },
          source: { url: str, date: str },
        }),
      }),
    }, { maxItems: INTERVIEWS_MAX_ITEMS, maxBytes: INTERVIEWS_MAX_BYTES }),
  },
  prompter: {
    fontSize: num({ min: 10, max: 40 }),                // slider de la UI: 16–32
    mirror: bool, hideCommands: bool, hideTimers: bool, autoSwitch: bool,
    chatLines: num({ int: true, min: 10, max: 200 }),   // la UI ya acota 20–200
    micTrack: str, css: str,
  },
  widgets: {
    chat: CHAT_FIELDS,
    chatVariants: CHAT_VARIANTS,
    goals: list(GOAL_BOX),
    // scope (#357): «stream» = this stream's last supporters; «all» = the last ones of every stream.
    latest: { items: arrStr(SUPPORT_TYPES), label: str, scope: en(['stream', 'all']), css: str },
    // items is optional: without it the ticker shows the «Últimos» types.
    ticker: { label: str, items: arrStr(SUPPORT_TYPES), count: num({ int: true, min: 1, max: 100 }), speed: num({ int: true, min: 10, max: 500 }), css: str },
    credits: { title: str, subtitle: str, speed: num({ int: true, min: 10, max: 500 }), css: str },
    viewers: { platforms: arrStr(['twitch', 'youtube']), showTotal: bool, showPeak: bool, css: str },
    thanks: THANKS_FIELDS,
    rotator: ROTATOR_FIELDS,
    socials: SOCIALS_FIELDS,
    nowPlaying: NOW_PLAYING_WIDGET_FIELDS,
    interview: { css: str },
  },
};

// Las vistas guardadas usan exactamente el esquema de las secciones en activo.
CONFIG_SCHEMA.customOverlayCss = { kind: 'overlayCssMap' };
CONFIG_SCHEMA.themes = { kind: 'savedThemes', keepInvalid: true };

/** Valida una instantánea completa, sin aceptar secciones globales ni campos ausentes. */
export function validateLook(look) {
  if (!look || typeof look !== 'object' || Array.isArray(look)) return [{ path: 'look', message: 'look: se esperaba un objeto' }];
  const errors = [];
  for (const key of Object.keys(look)) if (!LOOK_SECTIONS.includes(key)) errors.push({ path: key, message: `${key}: sección ajena al tema` });
  for (const key of LOOK_SECTIONS) {
    const value = look[key], array = key === 'commands' || key === 'timers';
    if (array ? !Array.isArray(value) : (!value || typeof value !== 'object' || Array.isArray(value)))
      errors.push({ path: key, message: `${key}: se esperaba ${array ? 'una lista' : 'un objeto'}` });
  }
  if (errors.length) return errors;
  return validatePatch(Object.fromEntries(LOOK_SECTIONS.map(key => [key, look[key]])));
}

// Mismas reglas para avatares guardados y para los parches del CRUD.
export function themeAvatarError(avatar, { allowEmpty = false } = {}) {
  if (!avatar || typeof avatar !== 'object' || Array.isArray(avatar)) return 'El avatar debe ser un objeto';
  if (Object.keys(avatar).some(key => key !== 'image' && key !== 'color')) return 'El avatar solo admite imagen y color';
  if (Object.hasOwn(avatar, 'color') && !(allowEmpty && avatar.color === '') &&
      (typeof avatar.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(avatar.color))) return 'El color del avatar debe ser #RRGGBB';
  if (Object.hasOwn(avatar, 'image') && !(allowEmpty && avatar.image === '') &&
      (typeof avatar.image !== 'string' || !/^[^/\\\\\x00-\x1f\x7f]+\.(?:png|jpe?g|webp|gif)$/i.test(avatar.image)))
    return 'El avatar admite imágenes PNG, JPG, WebP o GIF';
  return null;
}

function validateSavedThemes(value, prefix, errors) {
  const fail = (path, message) => errors.push({ path, message: `${path}: ${message}` });
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(prefix, 'se esperaba un objeto');
  if (typeof value.activeId !== 'string') fail(`${prefix}.activeId`, 'se esperaba un id');
  if (!Array.isArray(value.saved) || value.saved.length < 1 || value.saved.length > 10)
    return fail(`${prefix}.saved`, 'se esperaba entre 1 y 10 temas');
  const ids = new Set(), names = new Set();
  for (const [i, item] of value.saved.entries()) {
    const p = `${prefix}.saved.${i}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) { fail(p, 'se esperaba un tema'); continue; }
    if (typeof item.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id) || item.id.length > 40 || ids.has(item.id)) fail(`${p}.id`, 'id no válido o repetido');
    else ids.add(item.id);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() || item.name.length > 40 || names.has(item.name.toLowerCase())) fail(`${p}.name`, 'nombre no válido o repetido');
    else names.add(item.name.toLowerCase());
    if (Object.hasOwn(item, 'avatar')) {
      const error = themeAvatarError(item.avatar);
      if (error) fail(`${p}.avatar`, error);
    }
    if (item.id === value.activeId) {
      if (Object.hasOwn(item, 'look')) fail(`${p}.look`, 'el tema activo vive en la configuración');
    } else {
      for (const error of validateLook(item.look)) {
        const suffix = error.path === 'look' ? '' : `.${error.path}`;
        errors.push({ path: `${p}.look${suffix}`, message: `${p}.look${suffix}: ${error.message}` });
      }
    }
  }
  if (!ids.has(value.activeId)) fail(`${prefix}.activeId`, 'no existe el tema activo');
}

// ---------- validación ----------
const TIPO = { num: 'un número', str: 'un texto', bool: 'true o false', enum: 'uno de los valores permitidos', arrStr: 'una lista de textos' };

function overlayCssError(id, css, path) {
  if (!CUSTOM_OVERLAY_ID.test(id) || PROTO_KEYS.has(id) || typeof css !== 'string')
    return `${path}: se esperaba un id de overlay y CSS de texto`;
  if (JSON.stringify(css).length > CUSTOM_OVERLAY_MAX_BYTES)
    return `${path}: el CSS es demasiado grande (máx. ${Math.round(CUSTOM_OVERLAY_MAX_BYTES / 1000)} KB)`;
  return null;
}

function checkNode(node, value, path, errors) {
  if (node?.kind === 'savedThemes' && value !== undefined) { validateSavedThemes(value, path, errors); return; }
  if (node?.kind === 'overlayCssMap' && value !== undefined) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) errors.push({ path, message: `${path}: se esperaba un mapa de CSS` });
    else {
      for (const [id, css] of Object.entries(value)) {
        const entry = `${path}.${id}`, message = overlayCssError(id, css, entry);
        if (message) errors.push({ path: entry, message });
      }
      if (Object.keys(value).length > CUSTOM_OVERLAYS_MAX_ITEMS || JSON.stringify(value).length > CUSTOM_OVERLAYS_MAX_BYTES)
        errors.push({ path, message: `${path}: el mapa de CSS es demasiado grande` });
    }
    return;
  }
  if (node?.kind === 'scheduleurl' && value !== undefined) {
    if (value !== '' && !validScheduleCalendarUrl(value)) errors.push({ path, message: SCHEDULE_CALENDAR_URL_ERROR });
    return;
  }
  if (node?.kind === 'cursorfolder' && value !== undefined) {
    if (!validCursorLoggerFolder(value))
      errors.push({ path, message: `${path}: se esperaba una ruta absoluta local de Windows o un valor vacío` });
    return;
  }
  if (node?.kind === 'mbxhuburl' && value !== undefined) {
    if (!validMbxhubUrl(value)) errors.push({ path, message: `${path}: se esperaba una URL http:// o https:// de loopback o de una dirección IP privada de la LAN, sin credenciales, consulta ni fragmento` });
    return;
  }
  if (node === PROGRAM_SCHEMA || node === CURSOR_LOGGER_SCHEMA || NOW_PLAYING_SECTIONS.has(node)) {
    if (value !== undefined) checkObject(node, value, path, errors);
    return;
  }
  if (node === OBS_SCHEMA && value === null) {
    errors.push({ path, message: `${path}: se esperaba un objeto` });
    return;
  }
  if (node?.kind === 'wsurl' && value !== undefined) {
    try {
      if (typeof value !== 'string' || !/^wss?:\/\//i.test(value) || value.trim() !== value) throw 0;
      const url = new URL(value);
      if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash) throw 0;
    } catch { errors.push({ path, message: `${path}: se esperaba una URL ws:// o wss:// válida (sin usuario ni contraseña)` }); }
    return;
  }
  if (node === THANKS_FIELDS && value !== undefined) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push({ path, message: `${path}: se esperaba un objeto` });
      return;
    }
    for (const key of Object.keys(THANKS_FIELDS)) if (Object.hasOwn(value, key) && value[key] === null)
      errors.push({ path: `${path}.${key}`, message: `${path}.${key}: no admite null` });
  }
  // Solo la lista nueva exige elementos completos y no acepta null. Los demás nodos
  // conservan su política histórica de parches parciales y valores ausentes.
  if (node === CHAT_VARIANTS && value !== undefined) {
    if (!Array.isArray(value)) {
      errors.push({ path, message: `${path}: se esperaba una lista de variantes` });
      return;
    }
    const ids = new Set();
    for (const [i, item] of value.entries()) {
      const itemPath = `${path}.${i}`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push({ path: itemPath, message: `${itemPath}: se esperaba un objeto de variante` });
        continue;
      }
      for (const [field, rule] of Object.entries(CHAT_VARIANTS.item)) {
        if (!rule.optional && item[field] == null) errors.push({ path: `${itemPath}.${field}`, message: `${itemPath}.${field}: campo obligatorio de la variante` });
      }
      if (typeof item.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id) || item.id === 'default') {
        errors.push({ path: `${itemPath}.id`, message: `${itemPath}.id: id de variante no válido o reservado (default)` });
      } else if (ids.has(item.id)) {
        errors.push({ path: `${itemPath}.id`, message: `${itemPath}.id: id de variante repetido` });
      } else ids.add(item.id);
      if (typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() || item.name.length > 60) {
        errors.push({ path: `${itemPath}.name`, message: `${itemPath}.name: nombre obligatorio, sin espacios exteriores y de hasta 60 caracteres` });
      }
      checkObject(CHAT_VARIANTS.item, item, itemPath, errors);
    }
    return;
  }
  if (value === null && node?.rejectNull) {
    errors.push({ path, message: node.kind === 'enum' ? `${path}: se esperaba uno de: ${node.values.join(', ')}` : `${path}: se esperaba ${TIPO[node.kind]}` });
    return;
  }
  if (value === undefined || value === null) return;   // ausente no es inválido: queda el default
  // objeto anidado sin kind (sección con esquema propio)
  if (node && node.kind === undefined && typeof node === 'object') {
    checkObject(node, value, path, errors);
    return;
  }
  const fail = motivo => errors.push({ path, message: `${path}: ${motivo}` });
  if (node.kind === 'crossBar') {
    checkObject(node.fields, value, path, errors);   // campos aislados: tipos y rangos
    crossCheckBar(value, path, errors);              // comprobación cruzada plataforma↔métrica
    return;
  }
  switch (node.kind) {
    case 'num':
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`se esperaba ${TIPO.num}`);
      if (node.int && !Number.isInteger(value)) return fail('se esperaba un número entero');
      if (node.min !== undefined && value < node.min) return fail(`el valor mínimo es ${node.min}`);
      if (node.max !== undefined && value > node.max) return fail(`el valor máximo es ${node.max}`);
      return;
    case 'str':
      if (typeof value !== 'string') return fail(`se esperaba ${TIPO.str}`);
      return;
    case 'bool':
      if (typeof value !== 'boolean') return fail(`se esperaba ${TIPO.bool}`);
      return;
    case 'enum':
      if (!node.values.includes(value)) return fail(`se esperaba uno de: ${node.values.join(', ')}`);
      return;
    case 'arrStr':
      if (!Array.isArray(value) || !value.every(v => typeof v === 'string')) return fail(`se esperaba ${TIPO.arrStr}`);
      if (node.values) {
        for (const v of value) if (!node.values.includes(v)) return fail(`cada elemento debe ser uno de: ${node.values.join(', ')}`);
      }
      return;
    case 'theme': {   // campo del tema de Apariencia: misma regla y mensaje que cleanTheme (#151)
      const motivo = themeFieldError(node.key, value);
      if (motivo) return fail(motivo);
      if (node.min !== undefined && value < node.min) return fail(`el valor mínimo es ${node.min}`);
      if (node.max !== undefined && value > node.max) return fail(`el valor máximo es ${node.max}`);
      return;
    }
    case 'list':
      if (!Array.isArray(value)) return fail('se esperaba una lista');
      if (node.maxItems !== undefined && value.length > node.maxItems) return fail(`como mucho ${node.maxItems} elementos`);
      if (node.maxBytes !== undefined &&
          (node === TELEPROMPTER_SCRIPTS ? teleprompterScriptsSize(value) : JSON.stringify(value).length) > node.maxBytes) {
        return fail(`ocupan demasiado: como mucho ${node.maxBytes} bytes de JSON`);
      }
      for (const [i, item] of value.entries()) {
        const itemPath = `${path}.${i}`, before = errors.length;
        checkObject(itemSchemaOf(node), item, itemPath, errors);
        if (node === TELEPROMPTER_SCRIPTS && errors.length === before) {
          const videoError = videoScriptError(item);
          if (videoError) {
            const field = `${itemPath}.${videoError.path}`;
            errors.push({ path: field, message: `${field}: ${videoError.reason}` });
          }
        }
        if (node.item?.kind === 'crossBar') crossCheckBar(item, itemPath, errors);
      }
      return;
    case 'struct':
      if (node.type === 'array' ? !Array.isArray(value) : (typeof value !== 'object' || value === null || Array.isArray(value))) {
        return fail(`se esperaba ${node.type === 'array' ? 'una lista' : 'un objeto'}`);
      }
      return;
    default: return; // nodo sin esquema: se acepta
  }
}

function checkObject(schema, value, prefix, errors) {
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push({ path: prefix, message: `${prefix}: se esperaba un objeto` });
    return;
  }
  for (const [k, node] of Object.entries(schema)) checkNode(node, value[k], `${prefix}.${k}`, errors);
}

/** Valida un parche parcial (PUT /api/config). Devuelve errores [{path, message}]. */
export function validatePatch(patch) {
  const errors = [];
  checkObject(CONFIG_SCHEMA, patch || {}, 'config', errors);
  return errors.map(e => ({ path: e.path.replace(/^config\./, ''), message: e.message.replace(/^config\./, '') }));
}

export const NEW_CHAT_VARIANT_CSS_ERROR = 'El CSS de una variante nueva empieza vacío';

/** La lista mantiene ids estables; una adición copia el chat salvo el CSS y usa el slug del CRUD. */
export function validateChatVariantsTransition(previous, next, defaultChat) {
  const errors = validatePatch({ widgets: { chatVariants: next } });
  if (errors.length || !Array.isArray(next)) return errors;
  const existing = Array.isArray(previous) ? [...previous] : [];
  const before = new Set(existing.map(v => v?.id));
  const after = new Set(next.map(v => v.id));
  if ([...before].some(id => !after.has(id)) && [...after].some(id => !before.has(id))) {
    errors.push({ path: 'widgets.chatVariants', message: 'widgets.chatVariants: no se puede cambiar el id de una variante; crea o borra por separado' });
    return errors;
  }
  const { id: _id, name: _name, css: _css, hideTimers = false, ...chat } = defaultChat || {};
  for (const [i, variant] of next.entries()) {
    if (before.has(variant.id)) continue;
    const expectedId = chatVariantId(variant.name, existing);
    const { id, name, css, hideTimers: variantHideTimers = false, ...fields } = variant;
    if (id !== expectedId) errors.push({ path: `widgets.chatVariants.${i}.id`, message: `widgets.chatVariants.${i}.id: el id debe ser el slug único del nombre (${expectedId})` });
    if (css !== '') errors.push({ path: `widgets.chatVariants.${i}.css`, message: NEW_CHAT_VARIANT_CSS_ERROR });
    // Las listas guardadas antes de #131 equivalen a haber dejado este filtro apagado.
    if (variantHideTimers !== hideTimers || !isDeepStrictEqual(fields, chat)) errors.push({ path: `widgets.chatVariants.${i}`, message: `widgets.chatVariants.${i}: una variante nueva debe copiar el chat predeterminado completo` });
    existing.push(variant);
  }
  return errors;
}

/** Import is a validated sequence on copies: delete, create from the default, then edit.
 * Existing ids stay stable; the final write remains a single atomic configuration write. */
export function validateImportedChatVariants(previous, next, defaultChat) {
  const errors = validatePatch({ widgets: { chatVariants: next } });
  if (errors.length) return errors;
  const old = Array.isArray(previous) ? previous : [];
  const wanted = new Set(next.map(v => v.id));
  let staged = old.filter(v => wanted.has(v.id));
  const check = candidate => {
    const [error] = validateChatVariantsTransition(staged, candidate, defaultChat);
    if (error) return error;
    staged = candidate;
  };
  const [deletion] = validateChatVariantsTransition(old, staged, defaultChat);
  if (deletion) return [deletion];
  for (const variant of next) {
    if (staged.some(v => v.id === variant.id)) continue;
    const match = /^(.*)-([2-9]|[1-9]\d+)$/.exec(variant.id);
    const long = variant.id.length > 60;
    const name = long ? match?.[1] : variant.id;
    if (!name || name.length > 60 || (long && !match))
      return [{ path: 'widgets.chatVariants', message: 'widgets.chatVariants: id imposible de crear' }];
    const generated = chatVariantId(name, staged);
    const stub = { ...structuredClone(defaultChat), css: '', id: generated, name };
    const added = check([...staged, stub]); if (added) return [added];
    if (long) {
      // A slug of at most 60 chars plus a canonical suffix is reachable by creating
      // then deleting earlier same-name variants. Prove that history symbolically:
      // expanding potentially billions of temporary rows would exhaust the server.
      const initial = chatVariantId(name, []);
      if (initial !== name && initial !== `${name}-2`)
        return [{ path: 'widgets.chatVariants', message: 'widgets.chatVariants: id imposible de crear' }];
      staged[staged.length - 1] = { ...stub, id: variant.id };
    }
  }
  const edited = check(next);
  return edited ? [edited] : [];
}

/** Tramos de ruta que llegarían al prototipo de los objetos: nunca se leen ni se escriben. */
export const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Hojas con un valor simple: por debajo no hay nada que guardar (lo convertiría en objeto). */
const HOJAS = new Set(['num', 'str', 'bool', 'enum', 'arrStr', 'theme', 'wsurl', 'scheduleurl', 'cursorfolder', 'mbxhuburl']);

/** Valida el valor de una ruta con puntos («overlay.queueMax», «widgets.goals.0.target»).
 *  Las rutas sin esquema (claves nuevas) se aceptan, pero nunca las que tocan el prototipo,
 *  las que bajan por debajo de un valor simple ni una sección entera sin validar. */
export function validatePath(dotted, value) {
  if (String(dotted).startsWith('widgets.thanks.') && value === null)
    return [{ path: dotted, message: `${dotted}: no admite null` }];
  const keys = String(dotted || '').split('.').filter(Boolean);
  if (keys[0] === 'customOverlayCss' && keys.length > 1) {
    if (keys.length !== 2 || !CUSTOM_OVERLAY_ID.test(keys[1]) || PROTO_KEYS.has(keys[1]))
      return [{ path: dotted, message: `${dotted}: se esperaba un id de overlay y CSS de texto` }];
    const message = value === undefined ? null : overlayCssError(keys[1], value, dotted);
    return message ? [{ path: dotted, message }] : [];
  }
  const proto = keys.find(k => PROTO_KEYS.has(k));
  if (proto) return [{ path: dotted, message: `${dotted}: ruta no válida («${proto}»)` }];
  let node = CONFIG_SCHEMA, prefix = '';
  for (const [i, k] of keys.entries()) {
    if (node === PROGRAM_SCHEMA) {
      node = node[k];
    } else if (node?.fields) {
      // nodo cruzado (goalBar de #128): sus campos viven en .fields
      node = node.fields[k];
    } else if (node && node.kind !== undefined) {
      // mapa de iconos del tema: se baja un nivel más, al icono de un tipo (#151)
      if (node.kind === 'theme' && node.key === 'icons' && i === keys.length - 1) {
        const motivo = themeIconError(k, value);
        return motivo ? [{ path: `${prefix}.${k}`, message: `${prefix}.${k}: ${motivo}` }] : [];
      }
      // lista de textos: un elemento por índice (escribir un texto o borrarlo)
      if (node.kind === 'arrStr' && /^\d+$/.test(k) && i === keys.length - 1) {
        if (value === undefined) return [];
        if (typeof value !== 'string') return [{ path: dotted, message: `${dotted}: se esperaba ${TIPO.str}` }];
        return node.values && !node.values.includes(value) ? [{ path: dotted, message: `${dotted}: tiene que ser uno de: ${node.values.join(', ')}` }] : [];
      }
      if (HOJAS.has(node.kind)) return [{ path: dotted, message: `${dotted}: ${prefix} no admite subcampos` }];
      if (node.kind !== 'list' || !/^\d+$/.test(k)) return [];   // no se puede bajar más: se acepta
      node = node.item;
    } else {
      node = node?.[k];
      if (node === undefined) return [];                          // ruta desconocida: se acepta
    }
    prefix = prefix ? `${prefix}.${k}` : k;
  }
  if (!node || value === undefined) return [];   // sin esquema, o borrar: se acepta
  // hoja o sección entera: misma validación que PUT /api/config (una sección, campo a campo)
  const errors = [];
  checkNode(node, value, prefix, errors);
  return errors;
}

// ---------- saneo al cargar ----------
/** Recorre el esquema sobre la configuración ya fusionada: cada hoja conocida e inválida
 *  se sustituye por su valor por defecto. Devuelve avisos [{path, message}] para el registro. */
export function sanitizeConfig(config, defaults) {
  const warnings = [];
  const walk = (schema, value, def, prefix) => {
    for (const [k, node] of Object.entries(schema)) {
      const path = `${prefix}.${k}`;
      const v = value?.[k], d = def?.[k];
      if (node === PROGRAM_SCHEMA || node === OBS_SCHEMA || node === CURSOR_LOGGER_SCHEMA || NOW_PLAYING_SECTIONS.has(node)) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) {
          value[k] = structuredClone(d);
          warnings.push({ path, message: `${path}: valor inválido; uso el valor por defecto` });
        } else walk(node, v, d, path);
        continue;
      }
      if (node.kind === undefined) { walk(node, v, d, path); continue; }
      // #118: dentro de una lista (comandos, timers, atajos, variaciones) la hoja inválida
      // vuelve a su default y el elemento se conserva: nunca se borra el elemento ni la lista.
      if (node.kind === 'list') {
        if (!Array.isArray(v)) continue;
        const itemSchema = itemSchemaOf(node);
        for (const [i, item] of v.entries()) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            walk(itemSchema, item, (Array.isArray(d) ? d[i] : undefined) ?? node.itemDef, `${path}.${i}`);
            if (node.item?.kind === 'crossBar') {   // comprobación cruzada: se avisa, no se sustituye
              const cross = [];
              crossCheckBar(item, `${path}.${i}`, cross);
              for (const c of cross) warnings.push({ path: c.path, message: c.message });
            }
          }
        }
        continue;
      }
      const errors = [];
      checkNode(node, v, path, errors);
      if (node.kind === 'savedThemes' && errors.length) {
        warnings.push({ path, message: `${path}: temas guardados inválidos; se conservan sin cambios` });
        continue;
      }
      if (errors.length && v !== undefined) {
        // Discriminadores (kind de acción y de paso): el valor inválido se conserva con aviso;
        // sustituirlo daría un efecto en vivo no pedido (el motor sí falla con kind desconocido).
        if (node.keepInvalid) {
          warnings.push({ path, message: `${path}: valor inválido; lo conservo tal cual (${JSON.stringify(v)})` });
          continue;
        }
        const reemplazo = node.repair ? node.repair(v) : (d !== undefined ? d : (node.def !== undefined ? node.def : defaultGenerico(node)));
        value[k] = structuredClone(reemplazo);
        warnings.push({ path, message: `${path}: valor inválido; uso el valor por defecto (${JSON.stringify(reemplazo)})` });
      }
    }
  };
  walk(CONFIG_SCHEMA, config, defaults, 'config');
  return warnings.map(w => ({ path: w.path.replace(/^config\./, ''), message: w.message.replace(/^config\./, '') }));
}

// ---------- aviso de claves desconocidas (una vez por ruta) ----------
const avisadas = new Set();
/** Resuelve una ruta con puntos en el esquema; undefined si no existe (ruta desconocida). */
export function schemaAt(dotted) {
  let node = CONFIG_SCHEMA;
  for (const k of String(dotted || '').split('.').filter(Boolean)) {
    if (node === PROGRAM_SCHEMA) node = node[k];
    else if (node && node.kind !== undefined) {
      if (node.kind === 'list' && /^\d+$/.test(k)) node = node.item;
      else return undefined;
    } else {
      node = node?.[k];
      if (node === undefined) return undefined;
    }
  }
  return node;
}
/** Avisa en el registro de cada ruta del parche que no esté en el esquema; solo la primera vez. */
export function warnUnknownKeys(patch, base = '') {
  for (const [k, v] of Object.entries(patch || {})) {
    const path = base ? `${base}.${k}` : k;
    const node = schemaAt(path);
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && node && (node.kind === undefined || node === PROGRAM_SCHEMA)) {
      // rama con esquema propio: baja comparando hoja a hoja
      warnUnknownKeys(v, path);
    } else if (node === undefined && !avisadas.has(path)) {
      avisadas.add(path);
      console.warn(`campo desconocido en la configuración: ${path}`);
    }
  }
}
