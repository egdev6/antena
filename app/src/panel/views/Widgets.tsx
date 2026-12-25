// Widgets (v3): el catálogo de widgets en tarjetas → slide con sus ajustes (O3.3: fuente, ajustes y vista previa).
// Los objetivos, lo único que creas tú, viven dentro de su tarjeta: tabla → objetivo (3.er nivel).
import { enc, get, post, put, del } from '../../lib/api';
import { live, useLive } from '../../lib/live';
import { useInterview } from '../../lib/InterviewControls';
import { goalMetricLabel } from '../../lib/goal';
import { patchWidgets } from '../../lib/patch';
import { BrowserSource, codeTab, confirmDelete, copy, EmptyState, guard, Icon, IconBtn, LazyInput, Panel, PfIcon, SegField, Stage, Switch, WidgetLayout } from '../../lib/ui';
import { IC } from '../../lib/icons';
import { useManualSave } from '../../lib/draft';
import { Box, Card, CardGroup, Dot, ListPanel, NameCell, PageHead, SaveBar, Slide, Tags } from '../../lib/layout';
import { go } from '../router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { FollowerEntry, FollowersList, GoalBar, GoalConfig, GoalValue, NowPlayingDesign, NowPlayingSource, RotatorMessage, SocialProfile, WidgetSection } from '../../lib/types';
import { CHAT_ANIMS, type ChatAnim } from '../../../../public/widgets/chat-anims.js';
import { SOCIAL_NAMES } from '../../../../public/social-icons.js';
import { ChatWidget } from './ChatWidget';
import { InterviewSettings } from './InterviewWidget';

export const origin = () => location.origin;
const INFO: Record<string, { title: string; path: string; size: string; w: number; h: number; desc: string; hint?: string }> = {
  chat: { title: 'Chat en pantalla', path: '/widget/chat', size: '600×900', w: 600, h: 900, desc: 'El chat de Twitch y YouTube juntos, con tu estilo. Ideal para la escena de solo cámara.' },
  latest: { title: 'Últimos', path: '/widget/latest', size: '1400×200', w: 1400, h: 260, desc: 'El último seguidor, sub, bits… de cada tipo que marques.' },
  ticker: { title: 'Ticker', path: '/widget/ticker', size: '1920×64', w: 1920, h: 120, desc: 'Una banda que recorre los apoyos más recientes de los tipos que elijas.' },
  viewers: { title: 'Espectadores', path: '/widget/viewers', size: '900×160', w: 900, h: 160, desc: 'Espectadores a la vez en Twitch y YouTube, por separado y en total. Se actualiza solo mientras emites.' },
  rotator: { title: 'Mensajes en pantalla', path: '/widget/rotator', size: '1200×120', w: 1200, h: 120, desc: 'Una lista de mensajes que van rotando en pantalla cada cierto tiempo, en orden o al azar. Son distintos de los mensajes programados del chat.' },
  socials: { title: 'Redes sociales', path: '/widget/socials', size: '1600×80', w: 1600, h: 80, desc: 'Tus redes sociales en una barra: el icono de cada plataforma con tu nick.' },
  thanks: { title: 'Agradecimientos', path: '/widget/thanks', size: '900×200', w: 900, h: 200, desc: 'Agradece a quienes te siguieron mientras antena estaba cerrada.' },
  nowplaying: { title: 'Ahora suena', path: '/widget/nowplaying', size: '1920×1080', w: 1920, h: 1080,
    desc: 'Portada y datos de la canción en una fuente transparente para Meld.',
    hint: 'Posición y tamaño: ajusta la fuente en Meld. Dentro de un overlay propio, manda el rectángulo de su hueco.' },
  interview: { title: 'Entrevista', path: '/widget/interview', size: '1920×1080', w: 1920, h: 1080, desc: 'La pregunta de la entrevista a pantalla completa, con su imagen, vídeo, YouTube o post y la fuente.' },
  credits: { title: 'Créditos', path: '/widget/credits', size: '1920×1080', w: 1920, h: 1080, desc: 'Créditos finales con todos los que han apoyado en el directo.' },
};
const SUPPORT_TYPES: [string, string][] = [['follow', 'Seguidor'], ['sub', 'Suscripción'], ['cheer', 'Bits'], ['raid', 'Raid'], ['superchat', 'Super Chat'], ['member', 'Miembro'], ['any', 'Cualquier evento']];
const q = (p: string, mode: string) => `${p}${p.includes('?') ? '&' : '?'}${mode}`;

function WField({ w, f, label, type = 'text', ...rest }: { w: string; f: string; label: ReactNode; type?: string; [k: string]: unknown }) {
  const val = useLive(s => ((s.config.widgets as WidgetSection | undefined)?.[w] as WidgetSection | undefined)?.[f] as string | number | boolean | undefined);
  if (type === 'switch') return <Switch checked={!!val} onChange={x => patchWidgets({ [w]: { [f]: x } })}>{label}</Switch>;
  if (type === 'number') return <label>{label}<input type="number" value={val === undefined ? '' : String(val)} {...rest} onChange={e => patchWidgets({ [w]: { [f]: Number(e.target.value) } })} /></label>;
  if (type === 'css') return <label>{label}<textarea className="code" spellCheck={false} value={val === undefined ? '' : String(val)} onKeyDown={codeTab} {...rest} onChange={e => patchWidgets({ [w]: { [f]: e.target.value } })} /></label>;
  return <label>{label}<input value={val === undefined ? '' : String(val)} {...rest} onChange={e => patchWidgets({ [w]: { [f]: e.target.value } })} /></label>;
}
/** Checkboxes for a list field. With `fallback`, an unset field shows that other field's values;
 *  the first change saves the whole list into this field. */
function ListChecks({ w, f, items, fallback }: { w: string; f: string; items: [string, string][]; fallback?: [string, string] }) {
  const field = (s: any, ww: string, ff: string) => ((s.config.widgets as WidgetSection | undefined)?.[ww] as WidgetSection | undefined)?.[ff] as string[] | undefined;
  const own = useLive(s => field(s, w, f));
  const inherited = useLive(s => (fallback ? field(s, fallback[0], fallback[1]) : undefined));
  const cur = own || inherited || [];
  return <>{items.map(([k, l]) => <label className="check" key={k}><input type="checkbox" checked={cur.includes(k)} onChange={e => patchWidgets({ [w]: { [f]: e.target.checked ? [...cur, k] : cur.filter(x => x !== k) } })} /> {l}</label>)}</>;
}

/** Animaciones de los mensajes del chat: las mismas para entrar y para salir. Los ids vienen de
 *  public/widgets/chat-anims.js; el Record obliga a dar una etiqueta por id, ni más ni menos. */
const CHAT_ANIM_LABELS: Record<ChatAnim, string> = { slide: 'Deslizante', fade: 'Desvanecida', pop: 'Pop', bounce: 'Rebote', zoom: 'Zoom', flip: 'Giro', blur: 'Desenfoque', drop: 'Caída', none: 'Sin animación' };
const CHAT_ANIM_OPTIONS: [string, string][] = CHAT_ANIMS.map(a => [a, CHAT_ANIM_LABELS[a]]);

export function Widget({ name }: { name: string }) {
  useManualSave();
  const info = INFO[name];
  if (!info) return <p className="hint">Widget desconocido.</p>;
  if (name === 'chat') return <ChatWidget info={info} anims={CHAT_ANIM_OPTIONS} />;
  let form: ReactNode = null;
  if (name === 'latest') form = <>
    <WField w="latest" f="label" label="Etiqueta" placeholder="Últimos (vacía = sin etiqueta)" />
    <LatestScope />
    <div className="lbl">Tipos de apoyo<div className="row field-ctl"><ListChecks w="latest" f="items" items={SUPPORT_TYPES} /></div></div>
    <WField w="latest" f="css" label="CSS de «últimos»" type="css" placeholder=".item .big { font-size: 34px; }" />
    <p className="css-help">Clases: <code>.root</code> <code>.root.col</code> <code>.label</code> <code>.item</code> <code>.item-{'<tipo>'}</code> <code>.item.empty</code> <code>.item.flash</code> <code>.kick</code> <code>.big</code> <code>.extra</code></p></>;
  if (name === 'ticker') form = <>
    <div className="lbl">Tipos de apoyo<div className="row field-ctl"><ListChecks w="ticker" f="items" items={SUPPORT_TYPES} fallback={['latest', 'items']} /></div></div>
    <p className="hint">Hasta que los cambies, usa los mismos tipos que «Últimos». Recorre los eventos más recientes de esos tipos.</p>
    <div className="row3">
      <WField w="ticker" f="label" label="Etiqueta" />
      <WField w="ticker" f="count" label="Eventos" type="number" min={1} max={30} />
      <WField w="ticker" f="speed" label="Velocidad (px/s)" type="number" min={10} max={300} />
    </div>
    <WField w="ticker" f="css" label="CSS del ticker" type="css" placeholder=".band { border-top-color: #fff; }" />
    <p className="css-help">Clases: <code>.root</code> <code>.band</code> <code>.label</code> <code>.track</code> <code>.run</code> <code>.it</code> <code>.it b</code> <code>.k</code></p></>;
  if (name === 'viewers') form = <>
    <div className="lbl">Plataformas<div className="row field-ctl"><ListChecks w="viewers" f="platforms" items={[['twitch', 'Twitch'], ['youtube', 'YouTube']]} /></div></div>
    <WField w="viewers" f="showTotal" label="Mostrar el total (con dos plataformas)" type="switch" />
    <WField w="viewers" f="showPeak" label="Mostrar el pico del directo" type="switch" />
    <WField w="viewers" f="css" label="CSS personalizado" type="css" placeholder=".item .big { font-size: 64px; }" />
    <p className="css-help">Clases: <code>.root</code> <code>.root.col</code> <code>.item</code> <code>.item-twitch</code> <code>.item-youtube</code> <code>.item-total</code> <code>.item.off</code> <code>.item.up</code> <code>.kick</code> <code>.big</code> <code>.extra</code></p>
    <p className="hint mt">Parámetros: <code>?platforms=twitch</code> · <code>?layout=column</code> · <code>?total=0</code> · <code>?peak=1</code>. La cifra se refresca cada «pollSec» de la alerta de récord.</p></>;
  if (name === 'thanks') form = <ThanksSettings />;
  if (name === 'rotator') form = <RotatorSettings />;
  if (name === 'socials') form = <SocialsSettings />;
  if (name === 'nowplaying') form = <NowPlayingSettings />;
  if (name === 'interview') form = <InterviewSettings />;
  if (name === 'credits') form = <>
    <div className="row2"><WField w="credits" f="title" label="Título" /><WField w="credits" f="speed" label="Velocidad (px/s)" type="number" min={10} max={300} /></div>
    <WField w="credits" f="subtitle" label="Línea final" />
    <WField w="credits" f="css" label="CSS personalizado" type="css" placeholder=".grp li { color: #FF8FA6; }" />
    <p className="css-help">Clases: <code>.roll</code> <code>.head</code> <code>.grp</code> <code>.grp li</code> <code>.end</code> <code>.kick</code> <code>.big</code> <code>.sub</code> <code>.hl</code></p>
    <div className="row"><button type="button" className="eg-btn eg-btn--primary eg-btn--sm" onClick={guard(() => post('/api/credits/play'))}>Lanzar créditos</button><button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" onClick={guard(() => post('/api/credits/stop'))}>Parar</button></div>
    <p className="hint mt">Parámetros: <code>?transparent</code> (sin fondo) · <code>?autoplay</code> · <code>?loop</code>. Se lanzan desde aquí, desde el MCP, con una acción o con un atajo del Stream Deck.</p></>;
  return <Slide crumb={<><a href="#/widgets">Widgets</a> › {info.title}</>} title={info.title} desc={info.desc} back="#/widgets" wide
    foot={<SaveBar />}>
    <WidgetLayout
      source={<BrowserSource url={origin() + info.path} size={info.size} hint={info.hint} />}
      preview={<Stage eyebrow="Vista previa" aside={<span>Datos de ejemplo</span>} src={q(info.path, 'demo')} w={info.w} h={info.h} />}>
      <Panel>{form}</Panel>
    </WidgetLayout>
  </Slide>;
}

const NOW_PLAYING_SOURCE_LABELS: Record<NowPlayingSource, string> = { off: 'Desactivado', musicbee: 'MusicBee', spotify: 'Spotify' };
const NOW_PLAYING_SOURCE_OPTIONS = Object.entries(NOW_PLAYING_SOURCE_LABELS) as [NowPlayingSource, string][];
const NOW_PLAYING_DESIGN_OPTIONS: [NowPlayingDesign, string][] = [
  ['card', 'A · Tarjeta glow'], ['vinyl', 'B · Portada y vinilo'], ['strip', 'C · Cinta inferior'],
];

function NowPlayingSettings() {
  const config = useLive(s => s.config.nowPlaying);
  const visual = useLive(s => s.config.widgets.nowPlaying);
  const status = useLive(s => s.status.nowPlaying);
  const source = config?.source ?? 'off';
  // Playback status belongs to the saved source; the Spotify account is reported independently.
  const active = status?.source === source ? status : undefined;
  const waiting = status ? 'Pendiente de guardar' : 'Comprobando conexión…';
  const account = status?.account;
  const spotifyLabel = account ? (active?.error ? 'Sin conexión' : 'Cuenta conectada') : active ? 'No conectada' : waiting;
  return <>
    <SegField label="Fuente de reproducción" value={source} options={NOW_PLAYING_SOURCE_OPTIONS}
      onChange={source => live.patchConfig({ nowPlaying: { source } })} />
    {source === 'musicbee' && <Box title="MusicBee" aside={<span role="status">
      <Dot tone={!active ? 'off' : active.error ? 'warn' : 'ok'}>{!active ? waiting : active.error ? 'Sin conexión' : 'Conectado'}</Dot>
    </span>}>
      <label>URL del complemento de MusicBee <input type="url" spellCheck={false} aria-describedby="nowplaying-mbxhub-help"
        value={config?.mbxhubUrl ?? 'http://127.0.0.1:8080'}
        onChange={e => live.patchConfig({ nowPlaying: { mbxhubUrl: e.currentTarget.value } })} /></label>
      <p className="hint" id="nowplaying-mbxhub-help">Dirección local del complemento de Antena para MusicBee. Meld no se conecta a esta URL.</p>
      {active?.error && <p className="lv-cnote is-warn">{active.error} Abre MusicBee, activa el complemento de Antena y revisa la URL.</p>}
    </Box>}
    {source === 'spotify' && <Box title="Spotify" aside={<span role="status">
      <Dot tone={active?.error || (active && !account) ? 'warn' : account ? 'ok' : 'off'}>{spotifyLabel}</Dot>
    </span>}>
      {account ? <p className="hint">Cuenta: <strong>{account}</strong></p> : active && <p className="hint">Ninguna cuenta vinculada.</p>}
      {active?.error && <p className="lv-cnote is-warn">{active.error}</p>}
      <a className="eg-btn eg-btn--secondary eg-btn--sm" href="#/conexiones/spotify">{account ? 'Gestionar Spotify' : 'Conectar Spotify'}</a>
    </Box>}
    <SegField label="Diseño" value={visual?.design ?? 'card'} options={NOW_PLAYING_DESIGN_OPTIONS}
      onChange={design => patchWidgets({ nowPlaying: { design } })} />
    <Switch checked={visual?.showAlbum ?? true} onChange={showAlbum => patchWidgets({ nowPlaying: { showAlbum } })}>Mostrar álbum</Switch>
    <Switch checked={visual?.hidePaused ?? true} onChange={hidePaused => patchWidgets({ nowPlaying: { hidePaused } })}>Ocultar en pausa</Switch>
    <WField w="nowPlaying" f="css" label="CSS personalizado" type="css" placeholder=".track-title { color: #fff; }" />
    <p className="css-help">Clases: <code>.root</code> <code>.track</code> <code>.art</code> <code>.artwork</code> <code>.record</code> <code>.kick</code> <code>.track-title</code> <code>.track-artist</code> <code>.track-album</code></p>
    <p className="hint">El estado de conexión y la vista previa usan los ajustes guardados.</p>
  </>;
}

/** Rotating on-screen messages: ordered list editor, cadence, visible time and order. */
function RotatorSettings() {
  const messages = useLive(s => (s.config.widgets.rotator?.messages || []) as RotatorMessage[]);
  const order = useLive(s => s.config.widgets.rotator?.order || 'sequential');
  const interval = useLive(s => Number(s.config.widgets.rotator?.intervalSec) || 240);
  const setMessages = (next: RotatorMessage[]) => patchWidgets({ rotator: { messages: next } });
  const move = (i: number, d: number) => { const next = [...messages]; const [m] = next.splice(i, 1); next.splice(i + d, 0, m); setMessages(next); };
  const perHour = messages.length ? Math.floor(3600 / interval) : 0;
  return <>
    <WField w="rotator" f="label" label="Etiqueta" placeholder="Mensaje (vacía = sin etiqueta)" />
    <div className="row3">
      <WField w="rotator" f="intervalSec" label="Segundos entre mensajes" type="number" min={5} max={3600} />
      <WField w="rotator" f="durationSec" label="Segundos en pantalla" type="number" min={1} max={3600} />
      <label>Orden <select value={order} onChange={e => patchWidgets({ rotator: { order: e.target.value } })}>
        <option value="sequential">En el orden de la lista</option><option value="random">Aleatorio sin repetir</option>
      </select></label>
    </div>
    <p className="hint">{messages.length
      ? `Sale un mensaje cada ${interval >= 60 ? `${+(interval / 60).toFixed(1)} min` : `${interval} s`}: ${perHour} por hora${messages.length > 1 ? `, cada uno unas ${+(perHour / messages.length).toFixed(1)} veces por hora` : ''}.`
      : 'Añade al menos un mensaje para que el widget muestre algo.'} Si el tiempo en pantalla es igual al intervalo, la tarjeta no se oculta y solo cambia el texto.</p>
    <h3 className="sub-h">Mensajes</h3>
    {messages.map((m, i) => <div className="row tight" key={m.id} style={{ flexWrap: 'nowrap', alignItems: 'center', marginBottom: 8 }}>
      <input style={{ flex: 1, minWidth: 0 }} aria-label={`Mensaje ${i + 1}`} value={m.text} maxLength={300} placeholder="Escribe el mensaje" onChange={e => setMessages(messages.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
      <IconBtn icon={IC.up} label="Subir" disabled={i === 0} onClick={() => move(i, -1)} />
      <IconBtn icon={IC.down} label="Bajar" disabled={i === messages.length - 1} onClick={() => move(i, 1)} />
      <IconBtn icon={IC.x} label="Quitar mensaje" onClick={() => { if (m.text.trim() && !confirm(`¿Quitar «${m.text.trim()}»?`)) return; setMessages(messages.filter((_, j) => j !== i)); }} />
    </div>)}
    <div><button type="button" className="eg-btn eg-btn--secondary eg-btn--sm" disabled={messages.length >= 50} onClick={() => setMessages([...messages, { id: 'm' + Date.now().toString(36), text: '' }])}><Icon d={IC.plus} className="eg-btn__icon" />Añadir mensaje</button></div>
    <WField w="rotator" f="css" label="CSS personalizado" type="css" placeholder=".item .text { font-size: 32px; }" />
    <p className="css-help">Clases: <code>.root</code> <code>.item</code> <code>.item.on</code> <code>.label</code> <code>.text</code></p>
    <p className="hint mt">La vista previa rota cada 5 s para que veas todos los mensajes. Los cambios se aplican al guardarlos.</p>
  </>;
}

/** Social bar: ordered list of profiles (platform + nick), optional label. */
function SocialsSettings() {
  const items = useLive(s => (s.config.widgets.socials?.items || []) as SocialProfile[]);
  const setItems = (next: SocialProfile[]) => patchWidgets({ socials: { items: next } });
  const edit = (i: number, change: Partial<SocialProfile>) => setItems(items.map((x, j) => (j === i ? { ...x, ...change } : x)));
  const move = (i: number, d: number) => { const next = [...items]; const [x] = next.splice(i, 1); next.splice(i + d, 0, x); setItems(next); };
  return <>
    <WField w="socials" f="label" label="Etiqueta" placeholder="Sígueme (vacía = sin etiqueta)" />
    <h3 className="sub-h">Redes</h3>
    {!items.length && <p className="hint">Añade al menos una red para que el widget muestre algo.</p>}
    {items.map((x, i) => <div className="row tight" key={x.id} style={{ flexWrap: 'nowrap', alignItems: 'center', marginBottom: 8 }}>
      <select style={{ flex: 'none', width: 150 }} aria-label={`Red ${i + 1}`} value={x.platform} onChange={e => edit(i, { platform: e.target.value })}>
        {Object.entries(SOCIAL_NAMES).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
      </select>
      <input style={{ flex: 1, minWidth: 0 }} aria-label={`Nick ${i + 1}`} value={x.handle} maxLength={60} placeholder="@tu_nick o tu web" onChange={e => edit(i, { handle: e.target.value })} />
      <IconBtn icon={IC.up} label="Subir" disabled={i === 0} onClick={() => move(i, -1)} />
      <IconBtn icon={IC.down} label="Bajar" disabled={i === items.length - 1} onClick={() => move(i, 1)} />
      <IconBtn icon={IC.x} label="Quitar red" onClick={() => setItems(items.filter((_, j) => j !== i))} />
    </div>)}
    <div><button type="button" className="eg-btn eg-btn--secondary eg-btn--sm" disabled={items.length >= 12} onClick={() => setItems([...items, { id: 's' + Date.now().toString(36), platform: 'twitch', handle: '' }])}><Icon d={IC.plus} className="eg-btn__icon" />Añadir red</button></div>
    <WField w="socials" f="css" label="CSS personalizado" type="css" placeholder=".item .handle { font-size: 32px; }" />
    <p className="css-help">Clases: <code>.root</code> <code>.label</code> <code>.item</code> <code>.item-{'<plataforma>'}</code> <code>.ico</code> <code>.handle</code></p>
    <p className="hint mt">Las redes sin nick no se muestran. Los cambios se aplican al guardarlos.</p>
  </>;
}

function LatestScope() {
  const scope = String(useLive(s => s.config.widgets.latest?.scope) || 'stream');
  return <>
    <label>Mostrar <select value={scope} onChange={e => patchWidgets({ latest: { scope: e.target.value } })}>
      <option value="stream">Este directo</option><option value="all">Histórico</option>
    </select></label>
    <p className="hint">«Este directo» empieza vacío en cada directo. «Histórico» muestra el último apoyo de cada tipo de todos tus directos; las alertas simuladas no cuentan.</p>
  </>;
}

function ThanksSettings() {
  const window = useLive(s => s.config.widgets.thanks?.window || 'lastStream');
  return <>
    <WField w="thanks" f="title" label="Título" />
    <div className="lbl">Plataformas<div className="row field-ctl"><ListChecks w="thanks" f="platforms" items={[["twitch", "Twitch"], ["youtube", "YouTube"]]} /></div></div>
    <label>Ventana <select value={window} onChange={e => patchWidgets({ thanks: { window: e.target.value } })}>
      <option value="all">Todos</option><option value="lastStream">Desde el último directo</option><option value="days">Últimos días</option>
    </select></label>
    <div className="row3"><WField w="thanks" f="days" label="Días" type="number" min={1} max={3650} />
      <WField w="thanks" f="maxNames" label="Máximo de nombres" type="number" min={1} max={1000} />
      <WField w="thanks" f="intervalSec" label="Segundos por nombre" type="number" min={1} max={3600} /></div>
    <WField w="thanks" f="showAnonymous" label="Mostrar suscripciones anónimas de YouTube" type="switch" />
    <WField w="thanks" f="css" label="CSS personalizado" type="css" placeholder=".item .big { font-size: 48px; }" />
    <p className="hint">Las fechas desconocidas se incluyen en cualquier ventana. Los ajustes se aplican al guardarlos.</p>
    <ThanksList />
  </>;
}

function ThanksList() {
  const [list, setList] = useState<FollowersList | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    const next = await get<FollowersList>('/api/followers?pending=true&shown=true');
    if (generation.current === current) setList(next);
  }, []);
  useEffect(() => {
    const refresh = () => { void guard(load)(); };
    refresh();
    const offStatus = live.on('status', refresh), offWidgets = live.on('widgets', refresh), offOpen = live.onOpen(refresh);
    return () => { generation.current++; offStatus(); offWidgets(); offOpen(); };
  }, [load]);
  const identify = (e: FollowerEntry) => e.id ? { platform: e.platform, id: e.id } : { platform: e.platform, name: e.name };
  const thank = async (selection: { entries: ReturnType<typeof identify>[]; anonymous: (string | null)[] }) => {
    setBusy(true);
    try {
      try { await post('/api/followers/thank', { ...selection, onlyShown: true }); }
      catch (error) { await load().catch(() => {}); throw error; }
      await load();
    } finally { setBusy(false); }
  };
  const shown = list?.shown;
  const pending = shown?.entries || [];
  const anonymous = shown?.anonymous.reduce((sum, a) => sum + a.count, 0) || 0;
  const canBulk = !!shown && (shown.entries.length > 0 || shown.anonymous.length > 0);
  return <section data-thanks-list>
    <h3 className="sub-h">Seguidores pendientes</h3>
    <p className="hint">Las acciones se aplican al momento; «Marcar los mostrados» usa los ajustes guardados del widget.</p>
    <div className="rows">{pending.length ? pending.map(e => <article className="eg-post eg-post--row" data-thanks-entry key={`${e.platform}:${e.id || e.name}`}>
      <div className="eg-post__content"><b>{e.name}</b><span className="eg-post__meta"><PfIcon platform={e.platform} /> {e.platform === 'youtube' ? 'YouTube' : 'Twitch'}</span></div>
      <button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" disabled={busy} onClick={guard(() => thank({ entries: [identify(e)], anonymous: [] }))}>Agradecido</button>
    </article>) : <EmptyState>No hay seguidores pendientes en el widget.</EmptyState>}</div>
    {anonymous > 0 && <p className="hint">YouTube: {anonymous} {anonymous === 1 ? 'suscripción anónima pendiente' : 'suscripciones anónimas pendientes'}.</p>}
    <button type="button" className="eg-btn eg-btn--secondary eg-btn--sm" data-thanks-bulk disabled={busy || !canBulk} onClick={guard(async () => {
      const current = await get<FollowersList>('/api/followers?pending=true&shown=true');
      const selected = current.shown;
      if (!selected.entries.length && !selected.anonymous.length) { await load(); return; }
      if (!confirm('¿Marcar como agradecidos los seguidores que muestra el widget?')) return;
      await thank({ entries: selected.entries.map(identify), anonymous: selected.anonymous.map(a => a.at) });
    })}>Marcar los mostrados…</button>
  </section>;
}

/** Widgets (v3): el catálogo de widgets en tarjetas. Lo que creas tú (los objetivos) vive dentro de su tarjeta. */
export function Widgets({ parts }: { parts: string[] }) {
  const goals: GoalConfig[] = useLive(s => s.config.widgets?.goals || []);
  const w = useLive(s => (s.config.widgets || {}) as any);
  const nowPlayingSource = useLive(s => s.config.nowPlaying?.source ?? 'off');
  const I = useLive(s => s.interactive);
  const interview = useInterview();
  const tp = useLive(s => s.teleprompter);
  const open = parts[1];
  const css = (x?: string) => (x ? [{ t: 'CSS propio', on: true }] : []);
  const shownGoals = goals.filter(g => g.visible !== false).length;
  const bars = goals.reduce((t, g) => t + g.bars.length, 0);
  const pend = (I?.questions?.list || []).filter((q: any) => q.status === 'pending').length;
  const url = (p: string) => <span className="lv-cmeta">{p}</span>;
  const copyBtn = (p: string) => <button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" onClick={() => copy(origin() + p)}>Copiar URL</button>;
  const fixed = (id: string, thumb: ReactNode, tags: { t: ReactNode; on?: boolean }[], action?: ReactNode) => {
    const i = INFO[id];
    return <Card key={id} href={`#/widgets/${id}`} label={`Abrir ${i.title}`} open={open === id} thumb={thumb} title={i.title} aside={<span className="lv-cmeta">{i.size}</span>}
      foot={<>{url(i.path)}<span className="sp" />{action || copyBtn(i.path)}</>}><Tags items={tags} /></Card>;
  };
  const screens = [
    fixed('chat', <div className="lv-wchat"><i style={{ width: '62%' }} /><i style={{ width: '80%' }} /><i style={{ width: '48%' }} /><i style={{ width: '72%' }} /><i style={{ width: '56%' }} /></div>,
      [...((w.chat?.platforms || ['twitch', 'youtube']) as string[]).map(p => ({ t: p === 'youtube' ? 'YouTube' : 'Twitch' })), ...css(w.chat?.css)]),
    <Card key="objetivos" href="#/widgets/objetivos" label="Abrir Objetivos" open={open === 'objetivos'} title="Objetivos" aside={<span className="lv-cmeta">1 capa por objetivo</span>}
      thumb={<div className="lv-wgoal">{(goals.flatMap(g => g.bars).slice(0, 3).length ? goals.flatMap(g => g.bars).slice(0, 3) : [null, null]).map((b, i) => <i key={i}><b style={{ width: [70, 55, 38][i] + '%', background: b && b.visible === false ? '#8a8f98' : undefined }} /></i>)}</div>}
      foot={<>{url('/widget/goal?id=…')}<span className="sp" /><a className="eg-btn eg-btn--ghost eg-btn--sm" href="#/widgets/objetivos">{goals.length ? 'Ver objetivos' : 'Crear el primero'}</a></>}>
      <Tags items={goals.length ? [{ t: goals.length === 1 ? '1 objetivo' : `${goals.length} objetivos`, on: true }, { t: `${shownGoals} en pantalla` }, { t: bars === 1 ? '1 barra' : `${bars} barras` }] : [{ t: 'Sin objetivos todavía' }]} />
    </Card>,
    fixed('latest', <div className="lv-wbar"><i /><i /><i /></div>,
      [{ t: (w.latest?.items || []).length ? `${(w.latest.items as string[]).length} tipos de apoyo` : 'Últimos apoyos' }, ...css(w.latest?.css)]),
    fixed('ticker', <div className="lv-wtick" />,
      [{ t: w.ticker?.items ? `${(w.ticker.items as string[]).length} tipos propios` : 'Tipos de «Últimos»' }, ...css(w.ticker?.css)]),
    fixed('viewers', <div className="lv-wbar"><i /><i /></div>,
      [...((w.viewers?.platforms || ['twitch', 'youtube']) as string[]).map(p => ({ t: p === 'youtube' ? 'YouTube' : 'Twitch' })), ...(w.viewers?.showTotal === false ? [] : [{ t: 'con total' }]), ...css(w.viewers?.css)]),
    fixed('thanks', <div className="lv-wcred"><b>GRACIAS</b><i /><i /></div>,
      [...((w.thanks?.platforms || ['twitch', 'youtube']) as string[]).map(p => ({ t: p === 'youtube' ? 'YouTube' : 'Twitch' })), ...css(w.thanks?.css)]),
    fixed('rotator', <div className="lv-wbar"><i /></div>,
      [{ t: (w.rotator?.messages || []).length ? `${(w.rotator.messages as unknown[]).length} mensajes` : 'Sin mensajes todavía', on: !!(w.rotator?.messages || []).length },
        { t: w.rotator?.order === 'random' ? 'Aleatorio' : 'En orden' }, ...css(w.rotator?.css)]),
    fixed('socials', <div className="lv-wbar"><i /><i /><i /><i /></div>,
      [{ t: (w.socials?.items || []).length ? `${(w.socials.items as unknown[]).length} redes` : 'Sin redes todavía', on: !!(w.socials?.items || []).length }, ...css(w.socials?.css)]),
    fixed('nowplaying', <div className="lv-wq"><small>Ahora suena</small>Portada y canción</div>,
      [{ t: NOW_PLAYING_SOURCE_LABELS[nowPlayingSource], on: nowPlayingSource !== 'off' }, ...css(w.nowPlaying?.css)]),
    fixed('credits', <div className="lv-wcred"><b>GRACIAS</b><i /><i /><i /><i /></div>, [{ t: w.credits?.title || 'Créditos del directo' }, ...css(w.credits?.css)],
      <button type="button" className="eg-btn eg-btn--secondary eg-btn--sm" onClick={guard(() => post('/api/credits/play'), 'Créditos en marcha')}>Lanzar créditos</button>),
  ];
  const direct = [
    <Card key="preguntas" href="#/preguntas" label="Ir a Preguntas" title="Preguntas" aside={<Dot tone={pend ? 'ok' : 'off'}>{pend ? `${pend} en cola` : 'Cola vacía'}</Dot>}
      thumb={<div className="lv-wq"><small>Pregunta del chat</small>{I?.questions?.current?.text || '¿Cómo testeáis los hooks?'}</div>}
      foot={<>{url('/widget/question')}<span className="sp" /><span className="lv-cmeta">Ir a la página →</span></>}><Tags items={[{ t: String(I?.config?.questions?.command || '!pregunta') }]} /></Card>,
    <Card key="tierlist" href="#/tierlist" label="Ir a Tier list" title="Tier list" aside={<Dot tone={I?.vote ? 'live' : I?.shownTierlist ? 'ok' : 'off'}>{I?.vote ? 'Votando' : I?.shownTierlist ? 'En pantalla' : 'Oculta'}</Dot>}
      thumb={<div className="lv-wbar col"><i /><i /><i /></div>}
      foot={<>{url('/widget/tierlist')}<span className="sp" /><span className="lv-cmeta">Ir a la página →</span></>}><Tags items={[{ t: (I?.tierlists || []).length === 1 ? '1 lista' : `${(I?.tierlists || []).length} listas` }]} /></Card>,
    <Card key="sorteo" href="#/sorteo" label="Ir a Sorteo" title="Sorteo" aside={<Dot tone={I?.giveaway?.open ? 'ok' : 'off'}>{I?.giveaway?.open ? `Abierto · ${I.giveaway.count}` : 'Cerrado'}</Dot>}
      thumb={<div className="lv-wcred"><b>SORTEO</b><i /><i /></div>}
      foot={<>{url('/widget/giveaway')}<span className="sp" /><span className="lv-cmeta">Ir a la página →</span></>}><Tags items={[{ t: String(I?.config?.giveaway?.command || '!sorteo') }]} /></Card>,
    <Card key="entrevista" href="#/entrevista" label="Ir a Entrevista" title="Entrevista" aside={<Dot tone={interview?.current ? 'live' : interview?.active ? 'ok' : 'off'}>{!interview?.active ? 'Sin entrevista activa' : `${interview.current ? 'En pantalla' : 'Lista'} · ${interview.progress.index} / ${interview.progress.total}`}</Dot>}
      thumb={<div className="lv-wq"><small>Entrevista</small>¿Qué harías distinto?</div>}
      foot={<>{url('/widget/interview')}<span className="sp" /><span className="lv-cmeta">Ir a la página →</span></>}><Tags items={[{ t: 'Pregunta + media' }, { t: 'YouTube' }, { t: 'Post' }]} /></Card>,
    <Card key="teleprompter" href="#/teleprompter" label="Ir a Teleprompter" title="Teleprompter" aside={<span className="lv-tag">Solo lo ves tú</span>}
      thumb={<div className="lv-wchat plain"><i style={{ width: '90%' }} /><i style={{ width: '84%', background: 'rgba(255,255,255,.3)' }} /><i style={{ width: '70%' }} /></div>}
      foot={<>{url('/widget/teleprompter')}<span className="sp" /><span className="lv-cmeta">Ir a la página →</span></>}><Tags items={[{ t: (tp?.scripts || []).length === 1 ? '1 guion' : `${(tp?.scripts || []).length} guiones` }, ...(tp?.playback?.playing ? [{ t: 'Leyendo', on: true }] : [])]} /></Card>,
  ];
  return <>
    <PageHead crumb={`Configurar · ${screens.length + direct.length} widgets`} title="Widgets"
      desc="Copia la URL de cada widget para añadirlo como fuente de navegador en tu programa de emisión." />
    <div className="lv-groups">
      <CardGroup tour="widgets-catalog" title="Capas de pantalla" count={screens.length} note="Se ajustan aquí y se dejan puestas en el programa de emisión" wide>
        {screens}
      </CardGroup>
      <CardGroup title="Se manejan en directo" count={direct.length} note="Pulsa una tarjeta para abrir su página" wide>
        {direct}
      </CardGroup>
    </div>
    {open && INFO[open] ? <Widget key={open} name={open} /> : null}
    {open === 'objetivos' ? <ObjetivosSlide parts={parts} goals={goals} /> : null}
  </>;
}

/** 2.º nivel: la tabla de tus objetivos, con «+ Nuevo objetivo». Cada objetivo abre un 3.er nivel. */
function ObjetivosSlide({ parts, goals }: { parts: string[]; goals: GoalConfig[] }) {
  const sub = parts[2];
  const metrics = useLive(s => s.metrics || {});
  const values: GoalValue[] = useLive(s => s.widgets?.goals || []);
  const label = (k: string) => goalMetricLabel(k, metrics);
  const rows = goals.map(g => {
    const href = `#/widgets/objetivos/${enc(g.id)}`;
    const vs = values.find(x => x.id === g.id);
    return { id: g.id, href, open: sub === g.id, cls: g.visible === false ? 'is-off' : undefined, cells: {
      name: <NameCell href={href} name={g.title} sub={`/widget/goal?id=${g.id}`} />,
      state: <Dot tone={g.visible === false ? 'off' : 'ok'}>{g.visible === false ? 'Oculto' : 'En pantalla'}</Dot>,
      bars: <Tags items={g.bars.map(b => {
        const value = vs?.bars?.find(x => x.id === b.id)?.value;
        return { t: `${b.platform === 'youtube' ? 'YT' : 'TW'} · ${label(b.metric).toLowerCase()} ${value === null ? '—' : (value ?? 0)}/${b.target}`, on: b.visible !== false };
      })} />,
      copy: <button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" onClick={() => copy(`${origin()}/widget/goal?id=${enc(g.id)}`)}>Copiar URL</button>,
    } };
  });
  return <>
    <Slide crumb={<><a href="#/widgets">Widgets</a> › Objetivos</>} title="Objetivos" back="#/widgets" wide
      head={<a className="eg-btn eg-btn--primary eg-btn--sm" href="#/widgets/objetivos/nuevo">+ Nuevo objetivo</a>}>
      <div className="lv-cols aside">
        <div className="lv-col">
          <ListPanel tour="goals-list" title="Mis objetivos" note="Cada uno es su propia capa en el programa de emisión. Pulsa uno para editar sus barras."
            cols={[{ key: 'name', label: 'Objetivo' }, { key: 'state', label: 'Estado' }, { key: 'bars', label: 'Barras' }, { key: 'copy', label: '' }]}
            rows={rows} empty={<>Todavía no hay objetivos. <a href="#/widgets/objetivos/nuevo">Crea el primero</a>.</>} />
        </div>
        <aside className="lv-col"><Box title="Cómo funcionan"><p className="hint">Una caja, varias metas: añade barras de Twitch y YouTube a un mismo objetivo. Los seguidores y las subs de Twitch y los suscriptores de YouTube muestran el total del canal y no se reinician en cada directo. Las demás barras cuentan por directo; +1, −1 y «Fijar» se aplican al momento.</p></Box></aside>
      </div>
    </Slide>
    {sub === 'nuevo' ? <NuevoObjetivo /> : sub && goals.some(g => g.id === sub) ? <GoalSlide key={sub} id={sub} /> : null}
  </>;
}

function NuevoObjetivo() {
  const metrics = useLive(s => s.metrics || {});
  const [d, setD] = useState({ title: '', platform: 'twitch', metric: 'follows', target: 10 });
  const create = guard(async () => {
    const r = await post<{ goal: GoalConfig }>('/api/goals', { title: d.title.trim() || 'Nuevo objetivo', platform: d.platform, metric: d.metric, target: d.target });
    live.update(s => ({ config: { ...s.config, widgets: { ...s.config.widgets, goals: [...(s.config.widgets?.goals || []), r.goal] } } }));
    go(`#/widgets/objetivos/${enc(r.goal.id)}`);
  });
  return <Slide crumb={<><a href="#/widgets">Widgets</a> › <a href="#/widgets/objetivos">Objetivos</a> › Nuevo</>} title="Nuevo objetivo" back="#/widgets/objetivos"
    tabs={[{ id: 'min', label: 'Lo mínimo' }, { id: 'rest', label: 'Barras y CSS, al crear', locked: true }]} tab="min" onTab={() => {}}
    foot={<footer className="lv-sfoot sticky"><span className="sp" /><a className="eg-btn eg-btn--ghost eg-btn--sm" href="#/widgets/objetivos">Cancelar</a><button type="button" className="eg-btn eg-btn--primary eg-btn--sm" onClick={create}>Crear objetivo</button></footer>}>
    <Box title="Lo mínimo">
      <label>Título <input autoFocus value={d.title} onChange={e => setD({ ...d, title: e.target.value })} placeholder="Meta de hoy" /></label>
      <div className="row3">
        <label>Plataforma <select value={d.platform} onChange={e => setD({ ...d, platform: e.target.value, metric: GOAL_METRICS[e.target.value][0] })}>{GOAL_PLATFORMS.map(p => <option key={p} value={p}>{p === 'youtube' ? 'YouTube' : 'Twitch'}</option>)}</select></label>
        <label>Qué cuenta <select value={d.metric} onChange={e => setD({ ...d, metric: e.target.value })}>{GOAL_METRICS[d.platform].map(k => <option key={k} value={k}>{goalMetricLabel(k, metrics)}</option>)}</select></label>
        <label>Meta <input type="number" min={1} value={d.target} onChange={e => setD({ ...d, target: Math.max(1, Number(e.target.value) || 1) })} /></label>
      </div>
      <p className="hint">Se crea con una barra. Después puedes añadir más (por ejemplo, una de YouTube) en el mismo objetivo.</p>
    </Box>
  </Slide>;
}

// Métricas válidas por plataforma (contrato de src/goals.mjs; los enums del schema son la fuente).
const GOAL_PLATFORMS = ['twitch', 'youtube'] as const;
const GOAL_METRICS: Record<string, string[]> = {
  twitch: ['follows', 'subs', 'bits', 'raids', 'events'],
  youtube: ['subscribers', 'superchats', 'members', 'events'],
};

function GoalSlide({ id }: { id: string }) {
  const goals: GoalConfig[] = useLive(s => s.config.widgets?.goals || []);
  const values: GoalValue[] = useLive(s => s.widgets?.goals || []);
  const metrics = useLive(s => s.metrics || {});
  const channelTotals = useLive(s => s.status.channelTotals);
  const [setVal, setSetVal] = useState<Record<string, string>>({});
  const g = goals.find(x => x.id === id);
  const reloadGoals = (list: GoalConfig[]) => live.update(s => ({ config: { ...s.config, widgets: { ...s.config.widgets, goals: list } } }));
  // Optimistic save: if the server rejects the change, the panel goes back to the saved list
  // instead of showing a value that does not exist (the error still reaches guard's toast).
  const saveOptimistic = async (next: GoalConfig[], request: () => Promise<unknown>) => {
    const saved = goals;
    reloadGoals(next);
    try { return await request(); } catch (e) { reloadGoals(saved); throw e; }
  };
  const saveGoal = (id: string, patch: Partial<GoalConfig>, themeId?: string) =>
    saveOptimistic(goals.map(g => (g.id === id ? { ...g, ...patch } : g)), () => put('/api/goals/' + enc(id), patch, { themeId }));
  const saveBar = (boxId: string, barId: string, patch: Partial<GoalBar>, themeId?: string) =>
    saveOptimistic(goals.map(g => (g.id === boxId ? { ...g, bars: g.bars.map(b => (b.id === barId ? { ...b, ...patch } : b)) } : g)),
      () => put(`/api/goals/${enc(boxId)}/bars/${enc(barId)}`, patch, { themeId }));
  // A metric only counts on some platforms: switching platform keeps the metric when it is valid
  // there and otherwise takes the first valid one, in the same request (the server checks the pair).
  const savePlatform = (boxId: string, b: GoalBar, platform: GoalBar['platform']) => {
    const valid = GOAL_METRICS[platform] || GOAL_METRICS.twitch;
    return saveBar(boxId, b.id, { platform, metric: valid.includes(b.metric) ? b.metric : valid[0] });
  };
  const setValue = (boxId: string, barId: string, value: number | null) => live.update(s => ({
    widgets: { ...s.widgets, goals: (s.widgets?.goals || []).map(g => (g.id === boxId ? { ...g, bars: g.bars.map(b => (b.id === barId ? { ...b, value } : b)) } : g)) },
  }));
  if (!g) return null;
  return <>
    {(() => {
      const vs = values.find(x => x.id === g.id);
      const visibleBars = g.visible === false ? 0 : g.bars.filter(b => b.visible !== false).length;
      const previewHeight = 210 + 60 * visibleBars;
      return <Slide key={g.id} crumb={<><a href="#/widgets">Widgets</a> › <a href="#/widgets/objetivos">Objetivos</a> › Objetivo</>} title={g.title} back="#/widgets/objetivos" close="#/widgets" wide
        foot={<footer className="lv-sfoot sticky"><button className="eg-btn eg-btn--ghost eg-btn--sm danger" onClick={guard(async () => { if (!confirmDelete(g.title, 'este objetivo')) return; const d = await del<{ goals: GoalConfig[] }>('/api/goals/' + enc(g.id)); reloadGoals(d.goals); go('#/widgets/objetivos'); })}>Borrar objetivo…</button><span className="sp" /><span className="lv-dirty">Los objetivos se guardan al momento: sus barras cuentan en directo.</span></footer>}>
        <article className="goal-card" data-tour="goals-editor">
        <p className="hint">{visibleBars} barras visibles · {g.visible === false ? 'Caja oculta' : 'En pantalla'}</p>
        <WidgetLayout
          source={<BrowserSource url={`${origin()}/widget/goal?id=${enc(g.id)}`} size={`1000×${previewHeight}`} hint="Añade una fuente de navegador con el tamaño indicado. Cada caja de objetivos es una fuente propia." />}
          /* O1.5: la preview se vuelve a montar al cambiar la config de la caja (no con cada valor) */
          preview={<Stage key={JSON.stringify(g)} eyebrow="Vista previa" aside={<span>{visibleBars ? 'Con los datos reales del directo' : 'Sin barras visibles en el overlay'}</span>} src={`/widget/goal?id=${enc(g.id)}&debug`} w={1000} h={previewHeight} />}>
        <Panel>
          <div className="row2">
            <label>Título <LazyInput themeScoped value={g.title} onCommit={guard((x: string, themeId?: string) => saveGoal(g.id, { title: x }, themeId))} /></label>
            <Switch checked={g.visible !== false} onChange={guard((x: boolean) => saveGoal(g.id, { visible: x }))}>Visible</Switch>
            <Switch checked={g.showMetric !== false} onChange={guard((x: boolean) => saveGoal(g.id, { showMetric: x }))}>Mostrar qué cuenta</Switch>
            <label>Etiqueta <LazyInput themeScoped aria-label="Etiqueta" placeholder="Objetivo" value={g.label || ''} onCommit={guard((x: string, themeId?: string) => saveGoal(g.id, { label: x }, themeId))} /></label>
            <Switch checked={g.showLabel !== false} onChange={guard((x: boolean) => saveGoal(g.id, { showLabel: x }))}>Mostrar etiqueta</Switch>
            <Switch checked={g.showTitle !== false} onChange={guard((x: boolean) => saveGoal(g.id, { showTitle: x }))}>Mostrar título</Switch>
          </div>
          {(g.bars || []).map(b => {
            const snapshot = vs?.bars?.find(x => x.id === b.id);
            const v = snapshot?.value === null ? '—' : (snapshot?.value ?? 0);
            const channel = snapshot?.source === 'channel' && snapshot.platform === b.platform && snapshot.metric === b.metric;
            const error = channel ? channelTotals?.[`${b.metric}@${b.platform}`]?.error : null;
            const validas = GOAL_METRICS[b.platform] || GOAL_METRICS.twitch;
            return <fieldset key={b.id} className="goal-bar-editor">
              <legend><PfIcon platform={b.platform === 'youtube' ? 'youtube' : 'twitch'} /> Barra · {b.platform === 'youtube' ? 'YouTube' : 'Twitch'}</legend>
              <div className="goal-fields">
                <label>Plataforma <select value={b.platform} onChange={guard(e => savePlatform(g.id, b, e.target.value as GoalBar['platform']))}>{GOAL_PLATFORMS.map(p => <option key={p} value={p}>{p === 'youtube' ? 'YouTube' : 'Twitch'}</option>)}</select></label>
                <label>Qué cuenta <select value={b.metric} onChange={guard(e => saveBar(g.id, b.id, { metric: e.target.value }))}>{validas.map(k => <option key={k} value={k}>{goalMetricLabel(k, metrics)}</option>)}</select></label>
                <label>Meta <LazyInput themeScoped type="number" min={1} value={b.target} onCommit={guard((x: string, themeId?: string) => saveBar(g.id, b.id, { target: Number(x) }, themeId))} /></label>
                <Switch checked={b.visible !== false} onChange={guard((x: boolean) => saveBar(g.id, b.id, { visible: x }))}>Visible</Switch>
              </div>
                <div className="goal-adjust"><span>Ahora: <b className="gval">{v}</b> / {b.target}</span>
                  <div className="row">
                    {[-1, 1].map(n => <button key={n} className="eg-btn eg-btn--ghost eg-btn--sm" onClick={guard(async () => { const d = await post<{ value: number | null }>(`/api/goals/${enc(g.id)}/bars/${enc(b.id)}/add`, { amount: n }); setValue(g.id, b.id, d.value); })}>{n > 0 ? '+1' : '−1'}</button>)}
                    <input type="number" aria-label={`Fijar valor de ${b.platform} · ${b.metric}`} placeholder="Valor" className="goal-set-value" value={setVal[b.id] ?? ''} onChange={e => setSetVal({ ...setVal, [b.id]: e.target.value })} />
                    <button className="eg-btn eg-btn--ghost eg-btn--sm" onClick={guard(async () => { const d = await post<{ value: number | null }>(`/api/goals/${enc(g.id)}/bars/${enc(b.id)}/set`, { value: Number(setVal[b.id] || 0) }); setValue(g.id, b.id, d.value); })}>Fijar</button>
                  </div></div>
              {channel && <p className="hint">Esta barra muestra el total real del canal. +1, −1 y «Fijar» aplican una corrección persistente (por ejemplo, para descontar tu propia sub).</p>}
              {error && <p className="hint err-inline" role="status">{error}</p>}
              <button className="eg-btn eg-btn--ghost eg-btn--sm danger" onClick={guard(async () => { if (!confirmDelete(null, 'esta barra')) return; const d = await del<{ bars: GoalBar[] }>(`/api/goals/${enc(g.id)}/bars/${enc(b.id)}`); reloadGoals(goals.map(x => (x.id === g.id ? { ...x, bars: d.bars } : x))); })}>Borrar barra</button>
            </fieldset>;
          })}
          <button className="eg-btn eg-btn--ghost eg-btn--sm" onClick={guard(async () => { const d = await post<{ bar: GoalBar }>(`/api/goals/${enc(g.id)}/bars`, { platform: 'twitch', metric: 'follows', target: 10 }); reloadGoals(goals.map(x => (x.id === g.id ? { ...x, bars: [...x.bars, d.bar] } : x))); })}>+ Añadir barra</button>
          <details className="goal-css"><summary>CSS personalizado</summary><label>CSS <LazyInput themeScoped as="textarea" className="code" spellCheck={false} style={{ minHeight: 70 }} placeholder=".title { color: #FF8FA6; }" value={g.css || ''} onCommit={guard((x: string, themeId?: string) => saveGoal(g.id, { css: x }, themeId))} /></label>
            <p className="css-help">Clases: <code>.goal</code> <code>.goal.done</code> <code>.kick</code> <code>.title</code> <code>.bar</code> <code>.bar.pf-twitch</code> <code>.bar.pf-youtube</code> <code>.fill</code> <code>.pf-ico</code> <code>.metric</code> <code>.pct</code></p></details>
        </Panel>
        </WidgetLayout></article></Slide>;
    })()}
  </>;
}

