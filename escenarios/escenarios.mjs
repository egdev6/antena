// Escenarios web de Antena. El arnés proporciona un export compilado, datos temporales,
// Chromium y el grabador. Se ejecuta la app real; las lecturas externas son ficticias.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants, readFileSync } from 'node:fs';
import { access, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export async function arrancar({ raiz, datos }) {
  await access(path.join(raiz, 'app/dist/index.html'));
  await mkdir(datos, { recursive: true });
  if ((await readdir(datos)).length) throw new Error('Los escenarios necesitan un directorio de datos vacío.');

  const { createApp } = await import(pathToFileURL(path.join(raiz, 'src/server.mjs')).href);
  const app = await createApp({ dataDir: datos, mediaDir: path.join(datos, 'media'), push: {}, log: () => {} });
  const yt = { subs: 100 };
  app.followers.readers.youtube = async () => ({ items: [], total: yt.subs });
  app.channelTotals.readers['subscribers@youtube'] = async () => yt.subs;

  const parar = async () => {
    app.followers.halt();
    app.channelTotals.halt();
    app.program.stop();
    app.program.dispose();
    try { await Promise.all([app.followers.flush(), app.channelTotals.flush(), app.session.flush()]); }
    finally { await app.closeHttp(); }
  };
  try {
    const listening = once(app.server, 'listening');
    app.server.listen(0, '127.0.0.1');
    await listening;
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const api = async (method, endpoint, body) => {
      const response = await fetch(base + endpoint, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000),
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`${method} ${endpoint} ${response.status} ${await response.text()}`);
      return response.json();
    };
    await api('PUT', '/api/config', { panel: { onboardingDone: true } });
    return { app, base, api, yt, raiz, parar };
  } catch (error) {
    await parar().catch(() => {});
    throw error;
  }
}

const quiet = page => page.addStyleTag({ content: '*{caret-color:transparent!important} .toast,.eg-toast{display:none!important}' }).catch(() => {});
const GUARDAR = '.lv-savebar button:has-text("Guardar")';

async function esperarOverlay(S, h, intentos = 100) {
  for (let n = 0; n < intentos && !S.app.bus.overlayCount(); n++) await h.sleep(100);
  h.assert.ok(S.app.bus.overlayCount() > 0, 'el overlay no se ha conectado');
}

const PW = { width: 1200, height: 1160 };
const FULL = { x: 0, y: 0, width: 1200, height: 1160 };
// Connections › YouTube is shot at a phone width. Its explanation is a paragraph that spans the whole panel: at 1200 px
// the lines are 879 px wide, but a vertical crop must stay ≤ 500 px wide to be legible and the harness never cuts a
// line (#155). The app's own responsive layout wraps the same text to ≤ 445 px at this width.
const PHONE = { width: 520, height: 1000 };
const abrirVista = async (panel, base, sleep) => {
  await panel.goto(base + '/#/prompter/vista');
  await panel.waitForSelector('[data-dock-module]'); await sleep(900); await quiet(panel);
  const top = await panel.evaluate(() => document.querySelector('#dock-editor').getBoundingClientRect().top + window.scrollY);
  await panel.evaluate(y => window.scrollTo(0, y - 60), top); await sleep(500);
};

async function dock(S, h) {
  const ctx = await h.contexto(S.base, { width: 1200, height: 1400 });
  const panel = await ctx.newPage(); const dock = await ctx.newPage(); const errs = [];
  panel.on('pageerror', e => errs.push(e.message)); dock.on('pageerror', e => errs.push(e.message));
  const rec = new h.Rec(panel, 'dock');
  await dock.setViewportSize({ width: 720, height: 880 });
  await dock.goto(S.base + '/dock'); await dock.waitForSelector('.d-tabs', { timeout: 15000 });
  await dock.evaluate(() => { window.__sinRecarga = 'marca-' + Math.random(); });
  const marca = await dock.evaluate(() => window.__sinRecarga);
  await abrirVista(panel, S.base, h.sleep);
  const vistaPrevia = panel.frameLocator('iframe[title="Vista previa del dock"]');
  await vistaPrevia.locator('.d-tabs').waitFor();
  const SEL = 'select[aria-label="Distribución del dock"]', ANCHO = '.eg-stage__bar button:has-text("Ancho")', ZONA = 'select[aria-label="Zona de Alertas"]';
  await rec.foto('dock-editor-1-automatica', { clip: { x: 0, y: 0, width: 1200, height: 1400 }, pantalla: 'paneles.vista.dock-editor', accion: 'Abrir Paneles › Vista (distribución Automática, vista previa Estrecho)', resultado: 'Editor del dock con la distribución Automática y la vista previa en pestañas', elementos: { distribucion: SEL, modulos: '.rows:has([data-dock-module])', vistaPrevia: '.eg-stage' }, recortes: ['modulos', 'distribucion', 'vistaPrevia'] });
  await panel.selectOption(SEL, 'columns'); await h.sleep(500);
  await rec.foto('dock-editor-2-columnas-estrecho', { clip: { x: 0, y: 0, width: 1200, height: 1400 }, pantalla: 'paneles.vista.dock-editor', accion: 'Elegir la distribución «Columnas» (vista previa aún en Estrecho: por debajo de 480 px el dock usa pestañas)', resultado: 'Selector en Columnas, vista previa sin cambio visible a 420 px', elementos: { distribucion: SEL, ancho: ANCHO, vistaPrevia: '.eg-stage' }, recortes: ['distribucion', 'vistaPrevia'] });
  await panel.locator(ANCHO).click(); await vistaPrevia.locator('.d-cols').waitFor();
  await rec.foto('dock-editor-3-columnas-ancho', { clip: { x: 0, y: 0, width: 1200, height: 1400 }, pantalla: 'paneles.vista.dock-editor', accion: 'Poner la vista previa en Ancho', resultado: 'La vista previa en vivo muestra los módulos en tres columnas (cambios sin guardar)', elementos: { distribucion: SEL, zonaAlertas: ZONA, vistaPrevia: '.eg-stage', ancho: ANCHO }, recortes: ['distribucion', 'vistaPrevia'] });
  await panel.selectOption(ZONA, { label: 'Audio' }); await h.sleep(1300);
  await rec.foto('dock-editor-4-zona', { clip: { x: 0, y: 0, width: 1200, height: 1400 }, pantalla: 'paneles.vista.dock-editor', accion: 'Asignar el módulo Alertas a la zona «Audio»', resultado: 'La vista previa recoloca Alertas en la columna Audio; aparece la barra «Cambios sin guardar»', elementos: { zonaAlertas: ZONA, vistaPrevia: '.eg-stage', guardar: GUARDAR }, recortes: ['zonaAlertas', 'vistaPrevia'] });
  // Only the top of the dock holds content (the rest is empty): clip it so no dead area enters the capture.
  const DC = { x: 0, y: 0, width: 720, height: 430 };
  await rec.foto('dock-abierto-1-antes', { page: dock, clip: DC, pantalla: 'dock.control', accion: 'Dock abierto (ventana de 720 px) antes de guardar el diseño', resultado: 'El dock sigue con la distribución de serie (pestañas Control · Audio · Interactivos)', elementos: { zonaAfectada: '.d-grid:has(.d-btn:has-text("Pausar"))' }, recortes: ['zonaAfectada'] });
  await panel.locator(GUARDAR).click();
  await panel.waitForSelector('.lv-savebar.is-open', { state: 'hidden' });
  await dock.setViewportSize({ width: 1200, height: 880 });
  await dock.waitForSelector('.d-col:has-text("Audio") .d-btn:has-text("Pausar")');
  h.assert.equal(await dock.evaluate(() => window.__sinRecarga), marca, 'el dock se ha recargado');
  await rec.foto('dock-abierto-2-despues', { page: dock, clip: { x: 0, y: 0, width: 1200, height: 620 }, pantalla: 'dock.columnas', accion: 'Guardar en Paneles › Vista y mostrar el dock abierto a 1200 px', resultado: 'El dock abierto pasa a columnas sin recargar (misma página, marca de sesión intacta); Alertas junto a Audio', elementos: { zonaAfectada: '.d-col:has(.d-btn:has-text("Pausar")) .d-grid' }, recortes: ['zonaAfectada'] });
  h.assert.deepEqual(errs, []);
  await ctx.close();
}

async function atajos(S, h) {
  const { dock } = await S.api('GET', '/api/config');
  dock.modules = dock.modules.map(({ id }) => ({ id, enabled: id === 'alerts' || id === 'marks' }));
  dock.zones = [{ id: 'control', label: 'Control', modules: ['alerts', 'marks', 'shortcuts'] }];
  await S.api('PUT', '/api/config', { dock });
  for (const [name, steps] of [['Pausa de alertas', [{ kind: 'builtin', action: 'pausa' }]], ['Marca de short', [{ kind: 'builtin', action: 'marca' }]], ['Abrir sorteo', [{ kind: 'builtin', action: 'abrir-sorteo' }]]]) await S.api('POST', '/api/shortcuts', { name, steps });
  const ctx = await h.contexto(S.base, PW);
  const panel = await ctx.newPage(); const dockP = await ctx.newPage(); const errs = [];
  panel.on('pageerror', e => errs.push(e.message)); dockP.on('pageerror', e => errs.push(e.message));
  const rec = new h.Rec(panel, 'atajos');
  await dockP.setViewportSize({ width: 400, height: 520 });   // narrow dock: larger text per CSS px on a phone-sized frame
  await dockP.goto(S.base + '/dock'); await dockP.waitForSelector('.d-btn', { timeout: 10000 });
  await dockP.evaluate(() => { window.__sinRecarga = 'marca-' + Math.random(); }); const marca = await dockP.evaluate(() => window.__sinRecarga);
  await abrirVista(panel, S.base, h.sleep);
  const ROW = '[data-dock-module="shortcuts"]', DC = { x: 0, y: 0, width: 400, height: 520 };
  await rec.foto('atajos-editor-1-desactivado', { clip: FULL, pantalla: 'paneles.vista.dock-editor', accion: 'Abrir el editor del dock: el módulo Atajos viene desactivado', resultado: 'Interruptor de Atajos apagado en la lista de módulos', elementos: { atajos: ROW, interruptor: ROW + ' label' }, recortes: ['atajos'] });
  await rec.foto('dock-atajos-1-sin-modulo', { page: dockP, clip: DC, pantalla: 'dock.control', accion: 'Dock abierto con Alertas y Marca (sin módulo Atajos)', resultado: 'El dock no muestra la sección Atajos', elementos: { pausar: '.d-btn:has-text("Pausar")' } });
  await panel.locator(ROW + ' label').click(); await h.sleep(900);
  await rec.foto('atajos-editor-2-activado', { clip: FULL, pantalla: 'paneles.vista.dock-editor', accion: 'Activar el módulo Atajos en el editor del dock', resultado: 'Interruptor de Atajos encendido; aparece «Cambios sin guardar»', elementos: { atajos: ROW, interruptor: ROW + ' label', guardar: GUARDAR }, recortes: ['atajos'] });
  await panel.locator(GUARDAR).click();
  await dockP.getByRole('region', { name: 'Atajos' }).waitFor();
  h.assert.equal(await dockP.evaluate(() => window.__sinRecarga), marca, 'el dock se ha recargado');
  await rec.foto('dock-atajos-2-lista', { page: dockP, clip: DC, pantalla: 'dock.atajos', accion: 'Guardar con el dock abierto', resultado: 'El dock muestra la sección Atajos con los atajos guardados (Pausa de alertas, Marca de short, Abrir sorteo)', elementos: { pausar: '.d-btn:has-text("Pausar")', atajo: '.d-btn.sc:has-text("Pausa de alertas")', seccion: '[aria-label="Atajos"]' } });
  await dockP.locator('.d-btn.sc:has-text("Pausa de alertas")').click();
  await dockP.waitForSelector('.d-btn:has-text("Reanudar")', { timeout: 8000 }); await h.sleep(900);
  await rec.foto('dock-atajos-3-pausa', { page: dockP, clip: DC, pantalla: 'dock.atajos', accion: 'Pulsar el atajo «Pausa de alertas» (paso integrado «pausa»)', resultado: 'El botón de Alertas pasa a «▶ Reanudar»: las alertas están en pausa (estado del motor de antena)', elementos: { reanudar: '.d-btn:has-text("Reanudar")', atajo: '.d-btn.sc:has-text("Pausa de alertas")' }, recortes: ['reanudar', 'atajo'] });
  h.assert.deepEqual(errs, []);
  await ctx.close();
}

async function youtube(S, h) {
  const ctx = await h.contexto(S.base, PW);
  const panel = await ctx.newPage(); const errs = [];
  panel.on('pageerror', e => errs.push(e.message));
  const rec = new h.Rec(panel, 'youtube');
  await panel.setViewportSize(PHONE);
  await panel.goto(S.base + '/#/conexiones/youtube'); await panel.waitForSelector('#youtube label:has-text("Avisar de suscriptores sin nombre")'); await h.sleep(900); await quiet(panel);
  const SW = '#youtube label:has-text("Avisar de suscriptores sin nombre")', EXPLICACION = '#youtube label:has-text("Avisar de suscriptores sin nombre") + .hint, #youtube .hint:has-text("totales exactos")';
  // From the top of the page down to the end of the explanation (the next switch starts right there).
  const hint = await panel.locator(EXPLICACION).first().boundingBox(); h.assert.ok(hint, 'sin caja para la explicación');
  await rec.foto('youtube-conexiones-interruptor', { clip: { x: 0, y: 0, width: PHONE.width, height: Math.round(hint.y + hint.height) }, pantalla: 'conexiones.youtube', accion: 'Abrir Conexiones › YouTube', resultado: 'Interruptor «Avisar de suscriptores sin nombre («+N suscriptores»)» activado por defecto, con la explicación de totales exactos por debajo de 1000', elementos: { interruptor: SW, explicacion: EXPLICACION }, recortes: ['interruptor'] });
  await panel.setViewportSize(PW);
  await panel.goto(S.base + '/#/historial'); await panel.waitForSelector('text=Historial de alertas'); await h.sleep(900);
  await rec.foto('historial-1-vacio', { clip: await clipContent(panel, '.lv-panel', h), pantalla: 'historial.alertas', accion: 'Abrir Historial de alertas antes de la lectura de YouTube', resultado: 'Historial sin alertas', elementos: { panel: '.lv-panel' }, recortes: ['panel'] });
  const ov = await ctx.newPage(); await ov.setViewportSize({ width: 1280, height: 720 }); await ov.goto(S.base + '/overlay?mute');
  await esperarOverlay(S, h);
  // The app's own logic: baseline read at 100 total, then a 103 read with no named subscribers => «+3 suscriptores».
  S.app.youtube.setStatus({ state: 'escuchando' });
  for (let n = 0; n < 100 && S.app.followers.snapshot().youtube.status === 'idle'; n++) await h.sleep(100);
  h.assert.equal(S.app.followers.snapshot().youtube.status, 'ok', 'la lectura inicial no terminó');
  S.yt.subs = 103;
  await S.app.refreshFollowers('youtube');
  await ov.locator('.alert-card.on .alert-name').filter({ hasText: '+3 suscriptores' }).waitFor();
  await h.sleep(900);
  await rec.foto('overlay-ytsubcount', { page: ov, clip: { x: 205, y: 185, width: 880, height: 400 }, omitBackground: true, pantalla: 'overlay.alerta.ytsubcount', accion: 'La lectura de YouTube pasa de 100 a 103 suscriptores totales sin suscriptores con nombre nuevos', resultado: 'El overlay real de alertas muestra «+3 SUSCRIPTORES · nuevos en el canal» (calculado por antena a partir del total)', elementos: {} });
  const fila = 'tr:has-text("+3 suscriptores"), [role=row]:has-text("+3 suscriptores")';
  await panel.reload(); await panel.waitForSelector(fila, { timeout: 15000 });
  await rec.foto('historial-2-ytsubcount', { clip: await clipContent(panel, '.lv-panel', h), pantalla: 'historial.alertas', accion: 'Abrir Historial de alertas tras la lectura', resultado: 'El historial lista «+3 suscriptores · nuevos en el canal» (Suscriptores sin nombre, YouTube)', elementos: { fila, panel: '.lv-panel' }, recortes: ['panel', 'fila'] });
  h.assert.deepEqual(errs, []);
  await ctx.close();
}

async function seguridad(S, h) {
  const { overlay } = await S.api('POST', '/api/custom-overlays', { name: 'Marcador del directo', html: '<div class="marco">EN DIRECTO</div>',
    css: '.marco{color:#fff}', width: 1280, height: 720, requestedPermissions: ['chat'] });
  // Narrow viewport: the editor fills the width (larger text per CSS px) and the overlay preview does not appear beside it.
  const PS = { x: 0, y: 0, width: 440, height: 1700 };
  const ctx = await h.contexto(S.base, { width: 440, height: 1700 });
  const panel = await ctx.newPage(); const errs = [];
  panel.on('pageerror', e => errs.push(e.message));
  const rec = new h.Rec(panel, 'seguridad');
  await panel.goto(S.base + '/#/overlays/' + overlay.id); await panel.waitForSelector('[data-perm="chat"]'); await h.sleep(1200); await quiet(panel);
  // The editor grew in later tags: make the page as tall as needed so the permissions panel is not cut by the viewport.
  const permisos = await panel.locator('article.panel:has([data-permisos])').first().boundingBox(); h.assert.ok(permisos, 'sin caja para el panel de permisos');
  PS.height = Math.max(PS.height, Math.ceil(permisos.y + permisos.height + 16));
  if (PS.height > panel.viewportSize().height) { await panel.setViewportSize({ width: PS.width, height: PS.height }); await h.sleep(400); }
  const SW = '[data-perm="chat"] label', TAB = '[role=tab]:has-text("CSS")', TA = 'textarea[data-code="css"]';
  const E = (extra = {}) => ({ interruptor: SW, permisos: '[data-permisos]', ...extra });
  const clipPermisos = () => clipVisible(panel, 'article.panel:has([data-permisos])', h);
  await rec.foto('seguridad-1-pendiente', { clip: await clipPermisos(), pantalla: 'overlays.editor.permisos', accion: 'Abrir un overlay propio que pide «Escribir en el chat»', resultado: 'Permisos: 0 de 1 aprobados, interruptor apagado', elementos: E() });
  await panel.locator(SW).click(); await h.sleep(1000);
  await rec.foto('seguridad-2-aprobado', { clip: await clipPermisos(), pantalla: 'overlays.editor.permisos', accion: 'Aprobar el permiso desde el panel (interruptor)', resultado: 'Permisos: 1 de 1 aprobados', elementos: E() });
  await panel.locator(TAB).click(); await h.sleep(400);
  // Fit the code box to its content (a few lines) so no blank area is captured.
  await panel.evaluate(sel => { const t = document.querySelector(sel); t.style.height = '84px'; t.style.minHeight = '0'; }, TA); await h.sleep(300);
  // The page never scrolls (tall viewport): capture only the band with the code box and the permissions under it,
  // so neither the white overlay preview nor empty page area enters the capture.
  const top = await panel.evaluate(sel => document.querySelector(sel).getBoundingClientRect().top, TA);
  const perm = await panel.evaluate(() => document.querySelector('[data-permisos]').getBoundingClientRect().bottom);
  const CL = { x: 0, y: Math.round(top - 80), width: 440, height: Math.round(perm - top + 80 + 130) };
  await rec.foto('seguridad-3-css', { clip: CL, pantalla: 'overlays.editor.codigo-css', accion: 'Abrir la pestaña CSS del overlay', resultado: 'Se ve el CSS actual; permiso aún aprobado', elementos: E({ codigoCss: TA }) });
  await panel.locator(TA).click(); await panel.keyboard.press('Control+End'); await panel.keyboard.type('\n.marco{box-shadow:0 0 40px #FF0036}'); await h.sleep(600);
  await rec.foto('seguridad-4-css-editado', { clip: CL, pantalla: 'overlays.editor.codigo-css', accion: 'Añadir una regla de sombra al CSS', resultado: 'Regla de sombra añadida; el permiso sigue aprobado hasta guardar', elementos: E({ codigoCss: TA }) });
  await panel.locator(GUARDAR).click(); await panel.waitForSelector('[data-approval-stale]', { timeout: 8000 }); await h.sleep(1500);
  await rec.foto('seguridad-5-reaprobar', { clip: CL, pantalla: 'overlays.editor.permisos', accion: 'Guardar el CSS modificado', resultado: 'Aviso del panel «El código ha cambiado desde que aprobaste los permisos. Se han retirado…»; Permisos: 0 de 1 aprobados', elementos: E({ aviso: '[data-approval-stale]' }), recortes: ['aviso'] });
  h.assert.deepEqual(errs, []);
  await ctx.close();
}

async function ademas(S, h) {
  // El WebSocket apunta al propio servidor HTTP del escenario, nunca a una instalación de OBS.
  const url = S.base.replace('http:', 'ws:') + '/captura-obs';
  await S.api('PUT', '/api/config', { program: { kind: 'obs' }, obs: { url } });
  const ctx = await h.contexto(S.base, PW);
  const panel = await ctx.newPage(); const errs = [];
  panel.on('pageerror', e => errs.push(e.message));
  const rec = new h.Rec(panel, 'ademas');
  await panel.goto(S.base + '/#/conexiones'); await panel.locator('.lv-conn:has-text("Conexión experimental")').getByText('No se puede conectar con OBS.', { exact: true }).waitFor(); await quiet(panel);
  await rec.foto('ademas-obs-conexiones', { clip: FULL, pantalla: 'conexiones.obs', accion: 'Con OBS elegido como programa de emisión, abrir Conexiones', resultado: 'Tarjeta «OBS Studio · Conexión experimental» sin conexión y botones Conectar/Desconectar; el selector de Programa de emisión muestra OBS', elementos: { tarjeta: '.lv-conn:has-text("Conexión experimental")', menu: 'nav a[href="#/meld"]', selector: '[role="radiogroup"][aria-label="Programa de emisión"]', url: '#obs-url' }, recortes: ['tarjeta'] });
  h.assert.deepEqual(errs, []);
  await ctx.close();
}

const FIRST = '¿Cómo empezó el proyecto ficticio?';
const SECOND = '¿Qué aprendiste con el proyecto ficticio?';
const USER = 'Ficticio';
const POST1 = 'Publicación de ejemplo para esta entrevista ficticia.';
const POST2 = 'Otro ejemplo ficticio sobre lo aprendido.';
const post = text => ({ type: 'post', author: '@ejemplo_ficticio', text,
  date: '2026-01-01', url: 'https://example.test/publicacion' });
const PACK = {
  version: 1, id: 'entrevista-ficticia', title: 'Entrevista ficticia', guest: { name: 'Invitado ficticio' },
  rounds: [
    { id: 'inicio', title: 'Inicio ficticio', items: [
      { id: 'q1', question: FIRST, aprobado: true, notes: 'Nota privada ficticia: preguntar por el inicio.', media: post(POST1) },
      { id: 'q2', question: SECOND, aprobado: true, notes: 'Nota privada ficticia: pedir un ejemplo.', media: post(POST2) },
    ] },
    { id: 'cierre', title: 'Cierre ficticio', items: [
      { id: 'q3', question: '¿Cuál es el siguiente paso ficticio?', aprobado: true, notes: 'Nota privada ficticia de cierre.' },
    ] },
  ],
};
const DOCK_VIEW = { width: 450, height: 900 };
const WIDGET = { x: 0, y: 0, width: 1920, height: 1080 };
const OVERLAY = { x: 80, y: 60, width: 1120, height: 600 };
const WELCOME_CSS = '.alert { --card-width: 700px; --name-size: 28px; --sub-size: 20px; --tile-size: 72px; --icon-size: 36px; }';
const DOCK_RECTS = {
  tarjeta: '#d-ip-entrevista .d-interview', progreso: '#d-ip-entrevista [data-interview-progress]',
  anterior: '#d-ip-entrevista [data-interview-act="previous"]', siguiente: '#d-ip-entrevista [data-interview-act="next"]',
  media: '#d-ip-entrevista [data-interview-act="media"]', pregunta: '#d-ip-entrevista [data-interview-current]',
};
const WIDGET_RECTS = { pregunta: '#q', publicacion: '#post', fuente: '#src' };

async function waitQuestion(page, text) {
  await page.waitForFunction(expected => document.querySelector('#root.on #text')?.textContent === expected &&
    document.querySelector('#root')?.dataset.fitted === '1', text, { timeout: 15000 });
}

// Frame the actual rendered component rather than guessing a page scroll offset.
async function clipVisible(page, selector, h, padding = 8) {
  const box = await page.locator(selector).first().boundingBox(), viewport = page.viewportSize();
  h.assert.ok(box && box.width > 0 && box.height > 0, `sin caja visible: ${selector}`);
  const x = Math.max(0, Math.floor(box.x - padding)), y = Math.max(0, Math.floor(box.y - padding));
  const right = Math.min(viewport.width, Math.ceil(box.x + box.width + padding));
  const bottom = Math.min(viewport.height, Math.ceil(box.y + box.height + padding));
  h.assert.ok(right > x && bottom > y, `fuera de pantalla: ${selector}`);
  return { x, y, width: right - x, height: bottom - y };
}

async function clipContent(page, last, h) {
  const clip = await clipVisible(page, 'main', h), box = await page.locator(last).first().boundingBox();
  h.assert.ok(box, `sin contenido: ${last}`);
  clip.height = Math.min(clip.height, Math.ceil(box.y + box.height + 16 - clip.y));
  return clip;
}

async function entrevista(S, h) {
  const config = await S.api('GET', '/api/config');
  const dockConfig = structuredClone(config.dock);
  dockConfig.modules.find(module => module.id === 'interview').enabled = true;
  await S.api('PUT', '/api/config', { dock: dockConfig });
  await S.api('POST', '/api/interviews/import', PACK);
  await S.api('POST', '/api/interviews/select', { id: PACK.id, itemId: 'q1' });
  const saved = await S.api('GET', '/api/interviews/' + PACK.id);
  const ctx = await h.contexto(S.base, { width: 1560, height: 1400 });
  const panel = await ctx.newPage(), dock = await ctx.newPage(), widget = await ctx.newPage(), errors = [];
  for (const page of [panel, dock, widget]) page.on('pageerror', e => errors.push(e.message));
  const rec = new h.Rec(panel, 'entrevista');

  await panel.goto(S.base + '/#/widgets');
  const group = 'section[aria-label="Se manejan en directo"]';
  const card = `${group} .lv-card:has(a[href="#/entrevista"])`;
  await panel.waitForSelector(card, { timeout: 20000 });
  await panel.locator(group).scrollIntoViewIfNeeded(); await h.sleep(400);
  await rec.foto('v0181-widgets-entrevista', { clip: await clipVisible(panel, group, h), pantalla: 'widgets.entrevista',
    accion: 'Abrir Widgets y buscar las tarjetas que se manejan en directo', resultado: 'La tarjeta Entrevista enlaza con su página',
    elementos: { grupo: group + ' .lv-group-h', tarjeta: card }, recortes: ['tarjeta'] });
  await panel.locator(`${card} a[href="#/entrevista"]`).click();
  await panel.waitForSelector(`.lv-list a[href="#/entrevista/${PACK.id}"]`, { timeout: 15000 });
  await rec.foto('v0181-entrevistas-lista', { clip: await clipContent(panel, '.lv-panel:has(.lv-list)', h), pantalla: 'entrevistas.lista',
    accion: 'Abrir la tarjeta Entrevista', resultado: 'La página lista la entrevista ficticia y ofrece + Nueva entrevista e Importar pack JSON',
    elementos: { acciones: '.view-head .actions', listado: '.lv-panel:has(.lv-list)' }, recortes: ['acciones', 'listado'] });
  await panel.locator(`.lv-list a[href="#/entrevista/${PACK.id}"]`).click();
  await panel.waitForSelector('[data-interview-item="q1"]', { timeout: 15000 });
  await panel.evaluate(() => {
    const slide = document.querySelector('.lv-slide'), head = slide.querySelector('.lv-shead');
    slide.scrollTop += document.querySelector('.interview-layout').getBoundingClientRect().top - head.getBoundingClientRect().bottom - 12;
  });
  await h.sleep(400);
  h.assert.equal(await panel.locator('.lv-savebar.is-open').count(), 0);
  h.assert.equal((await panel.locator('[data-interview-preview]').innerText()).includes('Nota privada ficticia: preguntar por el inicio.'), false);
  await rec.foto('v0181-entrevista-guion', { clip: await clipVisible(panel, '.interview-layout', h), pantalla: 'entrevistas.editor',
    accion: 'Abrir la entrevista ficticia', resultado: 'Guion con rondas y preguntas, edición y vista previa sin notas privadas',
    elementos: { guion: '.interview-outline', pregunta: 'label:has([data-field="question"])', vistaPrevia: '[data-interview-preview]' },
    recortes: ['guion', 'vistaPrevia'] });

  await panel.setViewportSize({ width: 1400, height: 900 });
  await panel.locator('[data-interview-item="q1"] [data-field="question"]').fill(FIRST + ' (edición ficticia)');
  await panel.waitForSelector('.lv-savebar.is-open'); await h.sleep(350);
  h.assert.deepEqual(await S.api('GET', '/api/interviews/' + PACK.id), saved);
  await rec.foto('v0181-entrevista-cambio', { clip: await clipVisible(panel, '.lv-drawer', h, 0), pantalla: 'entrevistas.guardar',
    accion: 'Editar una pregunta sin guardar', resultado: 'La barra muestra un cambio pendiente, Descartar y Guardar',
    elementos: { barra: '.lv-savebar.is-open', pregunta: '[data-interview-item="q1"] [data-field="question"]' }, recortes: ['barra'] });
  await panel.locator('[data-interview-item="q1"] [data-field="source-url"]').fill('https://example.test/fuente');
  await panel.waitForSelector('[data-interview-validation-link]');
  await panel.locator('[data-interview-validation-link]').click();
  await panel.waitForFunction(() => document.activeElement?.getAttribute('data-field') === 'source-date');
  await panel.evaluate(() => {
    const slide = document.querySelector('.lv-slide');
    const hint = document.querySelector('[data-interview-item="q1"] .interview-fields p.err-inline');
    const bar = document.querySelector('.lv-savebar.is-open');
    slide.scrollTop += Math.max(0, hint.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + 24);
  });
  await panel.waitForFunction(() => {
    const field = document.querySelector('[data-field="source-date"]').getBoundingClientRect();
    const bar = document.querySelector('.lv-savebar.is-open').getBoundingClientRect();
    const head = document.querySelector('.lv-shead').getBoundingClientRect();
    const hint = document.querySelector('[data-interview-item="q1"] .interview-fields p.err-inline').getBoundingClientRect();
    return hint.bottom < bar.top && field.top > head.bottom;
  });
  h.assert.deepEqual(await S.api('GET', '/api/interviews/' + PACK.id), saved);
  await rec.foto('v0181-entrevista-aviso', { clip: await clipVisible(panel, '.lv-drawer', h, 0), pantalla: 'entrevistas.guardar',
    accion: 'Introducir solo la URL de fuente y pulsar el aviso', resultado: 'El aviso lleva a Fecha de la fuente, marcada como inválida',
    elementos: { barra: '.lv-savebar.is-open', aviso: '[data-interview-validation-link]', campo: 'label:has([data-field="source-date"])' },
    recortes: ['barra', 'campo'] });
  await panel.locator('.lv-savebar button:has-text("Descartar")').click();
  await panel.waitForSelector('.lv-savebar.is-open', { state: 'hidden' });
  h.assert.deepEqual(await S.api('GET', '/api/interviews/' + PACK.id), saved);

  await dock.setViewportSize(DOCK_VIEW);
  await dock.goto(S.base + '/dock');
  await dock.locator('#d-t-interactivos').click({ timeout: 20000 });
  await dock.locator('#d-i-entrevista').click();
  await dock.waitForSelector('#d-ip-entrevista [data-interview-act="next"]', { timeout: 15000 });
  await dock.waitForFunction(() => document.querySelector('#d-ip-entrevista [data-interview-progress]')?.textContent === '1 / 3');
  await widget.setViewportSize({ width: WIDGET.width, height: WIDGET.height });
  await widget.goto(S.base + '/widget/interview');
  await waitQuestion(widget, FIRST);
  await widget.waitForFunction(text => !document.querySelector('#postbox')?.hidden && !document.querySelector('#src')?.hidden &&
    document.querySelector('#pt')?.textContent === text, POST1, { timeout: 15000 });
  const dockClip = async () => {
    const box = await dock.locator('#d-ip-entrevista .d-interview').boundingBox();
    h.assert.ok(box && box.y >= 0 && box.y + box.height <= DOCK_VIEW.height, 'la tarjeta del dock no cabe');
    return { x: 0, y: 0, width: DOCK_VIEW.width, height: Math.ceil(box.y + box.height + 10) };
  };
  await rec.foto('v0181-dock-1-media', { page: dock, clip: await dockClip(), pantalla: 'dock.entrevista',
    accion: 'Abrir Dock › Interactivos › Entrevista', resultado: 'Primera de tres preguntas, notas privadas, siguiente y controles',
    elementos: DOCK_RECTS, recortes: ['tarjeta'] });
  await rec.foto('v0181-widget-1-media', { page: widget, clip: WIDGET, omitBackground: true, pantalla: 'widget.entrevista',
    accion: 'Mostrar la primera pregunta en el widget', resultado: 'Pregunta a pantalla completa con publicación ficticia y Fuente',
    elementos: WIDGET_RECTS, recortes: ['pregunta', 'publicacion', 'fuente'] });
  await dock.locator('#d-ip-entrevista [data-interview-act="next"]').click();
  await dock.waitForFunction(expected => document.querySelector('#d-ip-entrevista [data-interview-current]')?.textContent === expected &&
    document.querySelector('#d-ip-entrevista [data-interview-progress]')?.textContent === '2 / 3', SECOND);
  await waitQuestion(widget, SECOND);
  await widget.waitForFunction(text => !document.querySelector('#postbox')?.hidden && !document.querySelector('#src')?.hidden &&
    document.querySelector('#pt')?.textContent === text, POST2, { timeout: 15000 });
  await rec.foto('v0181-dock-2-siguiente', { page: dock, clip: await dockClip(), pantalla: 'dock.entrevista',
    accion: 'Pulsar Siguiente en el dock', resultado: 'Segunda de tres preguntas con sus notas y la pregunta siguiente',
    elementos: DOCK_RECTS, recortes: ['tarjeta'] });
  await rec.foto('v0181-widget-2-siguiente', { page: widget, clip: WIDGET, omitBackground: true, pantalla: 'widget.entrevista',
    accion: 'Pulsar Siguiente en el dock', resultado: 'La segunda pregunta conserva su propia publicación ficticia y Fuente',
    elementos: WIDGET_RECTS, recortes: ['pregunta', 'publicacion', 'fuente'] });
  await dock.locator('#d-ip-entrevista [data-interview-act="media"]').click();
  await widget.waitForFunction(() => document.querySelector('#postbox')?.hidden && document.querySelector('#src')?.hidden);
  await dock.waitForFunction(() => document.querySelector('#d-ip-entrevista [data-interview-act="media"]')?.textContent === 'Mostrar media');
  await rec.foto('v0181-dock-media-oculta', { page: dock, clip: await dockClip(), pantalla: 'dock.entrevista',
    accion: 'Ocultar la media desde el dock', resultado: 'El control cambia a Mostrar media y la pregunta continúa activa', elementos: DOCK_RECTS });
  await rec.foto('v0181-widget-sin-media', { page: widget, clip: WIDGET, omitBackground: true, pantalla: 'widget.entrevista',
    accion: 'Ocultar la media desde el dock', resultado: 'La segunda pregunta permanece sobre fondo transparente, sin publicación ni Fuente', elementos: { pregunta: '#q' } });
  await dock.locator('#d-ip-entrevista [data-interview-act="media"]').click();
  await widget.waitForFunction(() => !document.querySelector('#postbox')?.hidden && !document.querySelector('#src')?.hidden);
  await dock.locator('#d-ip-entrevista [data-interview-act="previous"]').click();
  await waitQuestion(widget, FIRST);
  await dock.waitForFunction(expected => document.querySelector('#d-ip-entrevista [data-interview-current]')?.textContent === expected, FIRST);
  await rec.foto('v0181-dock-3-anterior', { page: dock, clip: await dockClip(), pantalla: 'dock.entrevista',
    accion: 'Pulsar Anterior en el dock', resultado: 'El dock vuelve a la primera pregunta', elementos: DOCK_RECTS });

  await panel.evaluate(() => { document.querySelector('.lv-slide').scrollTop = 0; });
  await panel.waitForFunction(() => document.querySelector('[data-interview-select]')?.textContent === 'Parar entrevista');
  await rec.foto('v0181-parar-1-panel', { clip: await clipVisible(panel, '.lv-shead', h), pantalla: 'entrevistas.parar',
    accion: 'Con la entrevista activa, abrir su cabecera', resultado: 'La acción disponible es Parar entrevista',
    elementos: { cabecera: '.lv-shead', parar: '[data-interview-select]' }, recortes: ['cabecera'] });
  await rec.foto('v0181-parar-1-widget', { page: widget, clip: WIDGET, omitBackground: true, pantalla: 'entrevistas.parar',
    accion: 'Antes de parar la entrevista', resultado: 'El widget muestra la primera pregunta y su publicación ficticia', elementos: WIDGET_RECTS });
  await panel.locator('[data-interview-select]').click();
  await widget.waitForFunction(() => !document.querySelector('#root')?.classList.contains('on'));
  await widget.waitForFunction(() => getComputedStyle(document.querySelector('#root')).opacity === '0');
  await panel.waitForFunction(() => document.querySelector('[data-interview-select]')?.textContent === 'Usar en directo');
  h.assert.deepEqual(await S.api('GET', '/api/interviews/' + PACK.id), saved);
  const stopped = await S.api('GET', '/api/interviews');
  h.assert.equal(stopped.activeId, ''); h.assert.equal(stopped.activeItemId, '');
  h.assert.ok(stopped.interviews.some(item => item.id === PACK.id));
  await rec.foto('v0181-parar-2-widget-vacio', { page: widget, clip: WIDGET, omitBackground: true, pantalla: 'entrevistas.parar',
    accion: 'Pulsar Parar entrevista', resultado: 'El widget queda vacío y transparente', elementos: {} });
  await panel.goto(S.base + '/#/entrevista');
  await panel.waitForSelector(`.lv-list a[href="#/entrevista/${PACK.id}"]`);
  await panel.waitForFunction(() => document.querySelector('.lv-list')?.textContent.includes('Guardada'));
  await rec.foto('v0181-parar-2-lista', { clip: await clipContent(panel, '.lv-panel:has(.lv-list)', h), pantalla: 'entrevistas.parar',
    accion: 'Volver al listado después de parar', resultado: 'La entrevista ficticia sigue guardada',
    elementos: { listado: '.lv-panel:has(.lv-list)' }, recortes: ['listado'] });
  h.assert.deepEqual(errors, []);
  await ctx.close();
}

async function overlay(S, h, type, vars, expected, filename, screen, action, result, rec) {
  const ctx = await h.contexto(S.base, { width: 1280, height: 720 });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(S.base + '/overlay?mute');
  await esperarOverlay(S, h);
  const response = await S.api('POST', '/api/simulate', { type, vars });
  h.assert.equal(response.ok, true);
  h.assert.equal(response.alert.title, expected.title);
  h.assert.equal(response.alert.text, expected.text);
  if (expected.sub) h.assert.equal(response.alert.sub, expected.sub);
  await page.waitForFunction(({ title, text, sub }) => {
    const card = document.querySelector('.alert-card.on');
    return card?.querySelector('.alert-title .t')?.textContent === title &&
      card?.querySelector('.alert-name')?.textContent === text &&
      (!sub || card?.querySelector('.alert-sub')?.textContent === sub);
  }, expected, { timeout: 10000 });
  await h.sleep(1000);
  await page.waitForFunction(() => {
    const text = document.querySelector('.alert-card.on .alert-name');
    return text && text.scrollWidth <= text.clientWidth;
  }, null, { timeout: 5000 });
  await rec.foto(filename, { page, clip: OVERLAY, omitBackground: true, pantalla: screen,
    accion: action, resultado: result, elementos: { tarjeta: '.alert-card .alert-box' }, recortes: ['tarjeta'] });
  h.assert.deepEqual(errors, []);
  await ctx.close();
}

async function bienvenida(S, h) {
  const ctx = await h.contexto(S.base, { width: 1400, height: 1160 });
  const panel = await ctx.newPage(), errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  const rec = new h.Rec(panel, 'bienvenida');
  await panel.goto(S.base + '/#/alertas/welcome');
  await panel.getByRole('tab', { name: /Variaciones/ }).click();
  await panel.waitForSelector('#tp-vars tr:has-text("Vuelve")', { state: 'visible', timeout: 15000 });
  const box = await panel.locator('#tp-vars .lv-panel').boundingBox();
  h.assert.ok(box && box.x >= 0 && box.y >= 0, 'no se ve la lista de variaciones');
  const x = Math.floor(box.x), y = Math.floor(box.y);
  const clip = { x, y, width: Math.min(Math.ceil(box.width), 1400 - x), height: Math.min(Math.ceil(box.height), 1160 - y) };
  await rec.foto('v018-bienvenida-variaciones', { clip, pantalla: 'alertas.bienvenida.variaciones',
    accion: 'Abrir Variaciones en Bienvenida', resultado: 'La variación Vuelve aparece en la lista',
    elementos: { variacion: '#tp-vars tr:has-text("Vuelve")' }, recortes: ['variacion'] });
  h.assert.deepEqual(errors, []);
  await ctx.close();
  await S.api('PUT', '/api/alerts/welcome', { css: WELCOME_CSS });
  await overlay(S, h, 'welcome', { user: USER, returning: false, platform: 'twitch' },
    { title: 'Bienvenida', text: `Primera vez de ${USER} hoy`, sub: '¡Gracias por estar aquí!' },
    'v018-bienvenida-primera', 'overlay.alerta.bienvenida', 'Simular la primera bienvenida',
    'La alerta muestra Primera vez de Ficticio hoy', rec);
}

async function bienvenidaVuelve(S, h) {
  await S.api('PUT', '/api/alerts/welcome', { css: WELCOME_CSS });
  const rec = new h.Rec(null, 'bienvenida-vuelve');
  await overlay(S, h, 'welcome', { user: USER, returning: true, platform: 'twitch' },
    { title: 'Bienvenida', text: `¡${USER}, qué bueno verte de nuevo!`, sub: '¡Gracias por estar aquí!' },
    'v018-bienvenida-vuelve', 'overlay.alerta.bienvenida', 'Simular la variación Vuelve',
    'La alerta saluda de nuevo a Ficticio', rec);
}

async function racha(S, h) {
  const rec = new h.Rec(null, 'racha');
  await overlay(S, h, 'streak', { user: USER, count: 3, platform: 'youtube' },
    { title: 'Racha', text: USER, sub: '3 directos seguidos' },
    'v018-racha', 'overlay.alerta.racha', 'Simular la alerta Racha de YouTube',
    'La alerta muestra 3 directos seguidos', rec);
}

async function regalos(S, h) {
  const rec = new h.Rec(null, 'regalos');
  await overlay(S, h, 'jewels', { user: USER, giftName: 'Rosa', count: 5, amount: 125,
    comboCount: 5, jewelsAmount: 25, giftUrl: '', altText: 'Regalo ficticio' },
    { title: 'Regalo de YouTube', text: USER, sub: 'Rosa ×5 · 125 Jewels' },
    'v018-jewels', 'overlay.alerta.jewels', 'Simular Regalo de YouTube',
    'La alerta muestra Rosa ×5 · 125 Jewels', rec);
}

async function registro(S, h) {
  await S.api('PUT', '/api/session', { title: 'Directo ficticio' });
  const ended = await S.api('POST', '/api/session/end', {});
  await S.api('POST', '/api/session/new', { title: 'Sesión ficticia siguiente' });
  const sessions = await S.api('GET', '/api/sessions');
  h.assert.ok(sessions.past.some(item => item.id === ended.session.id));
  const ctx = await h.contexto(S.base, { width: 1500, height: 1050 });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const rec = new h.Rec(page, 'registro');
  await page.goto(S.base + '/#/directos');
  const title = '#detalle input[aria-label="Título del directo"]';
  await page.waitForSelector(title, { timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#detalle input[aria-label="Título del directo"]')?.value === 'Directo ficticio');
  await rec.foto('v0181-directos-1-original', { clip: await clipContent(page, '.dx-explorer', h), pantalla: 'registro.directos',
    accion: 'Abrir Registro › Directos anteriores', resultado: 'El directo ficticio seleccionado tiene su título editable, junto a Resumen completo y Borrar directo…',
    elementos: { detalle: '#detalle .dx-detail-head', titulo: title }, recortes: ['detalle'] });
  await page.locator(title).fill('Ejemplo ficticio');
  await page.waitForFunction(() => document.querySelector('.dx-session h3')?.textContent === 'Ejemplo ficticio', null, { timeout: 15000 });
  const updated = await S.api('GET', '/api/sessions');
  h.assert.ok(updated.past.some(item => item.id === ended.session.id && item.title === 'Ejemplo ficticio'));
  await page.locator(title).blur();
  await rec.foto('v0181-directos-2-renombrado', { clip: await clipContent(page, '.dx-explorer', h), pantalla: 'registro.directos',
    accion: 'Renombrar el directo desde su cabecera', resultado: 'El título ficticio actualizado aparece en la cabecera y en la lista',
    elementos: { detalle: '#detalle .dx-detail-head', titulo: title }, recortes: ['detalle'] });
  h.assert.deepEqual(errors, []); await ctx.close();
}

async function emision(S, h) {
  S.app.viewers.readers.twitch = async () => ({ live: true, viewers: 42 });
  S.app.viewers.readers.youtube = async () => ({ live: true, viewers: 17 });
  await S.app.viewers.tick();
  const ctx = await h.contexto(S.base, { width: 450, height: 650 });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const rec = new h.Rec(page, 'emision');
  await page.goto(S.base + '/dock');
  await page.waitForFunction(() => document.querySelector('.d-stream [data-platform="twitch"] b')?.textContent === '42' &&
    document.querySelector('.d-stream [data-platform="youtube"] b')?.textContent === '17', null, { timeout: 20000 });
  const box = await page.locator('.d-stream').boundingBox();
  h.assert.ok(box && box.y + box.height <= 650, 'la tarjeta Emisión no cabe');
  await rec.foto('v0181-dock-emision', { clip: { x: 0, y: 0, width: 450, height: Math.ceil(box.y + box.height + 3) },
    pantalla: 'dock.emision', accion: 'Abrir la tarjeta Emisión con lecturas ficticias',
    resultado: 'Espectadores por separado: Twitch 42 y YouTube 17, con sus logos; sin programa de emisión conectado',
    elementos: { tarjeta: '.d-stream', espectadores: '.d-viewers' }, recortes: ['tarjeta'] });
  h.assert.deepEqual(errors, []); await ctx.close();
}

// From the top of `container` down to the end of `last`, so no empty area enters the capture.
async function clipTo(page, container, last, h, padding = 16) {
  const clip = await clipVisible(page, container, h, 0), box = await page.locator(last).first().boundingBox();
  h.assert.ok(box, `sin contenido: ${last}`);
  return { ...clip, height: Math.min(clip.height, Math.ceil(box.y + box.height + padding - clip.y)) };
}

// ---------- Personalizados: a custom overlay with settings fields ----------
const CUSTOM = {
  name: 'Marco de ejemplo', width: 1280, height: 720,
  html: '<div class="marco"><span class="titulo"></span></div>',
  css: '.marco{position:absolute;inset:32px;display:grid;place-items:center;box-sizing:border-box;border:6px solid var(--c,#ff0036);'
    + 'border-radius:28px;background:rgba(0,0,0,.4)}.titulo{font:700 var(--t,72px)/1.1 sans-serif;color:var(--c,#ff0036);text-align:center}',
  js: "antena.on('settings', s => { const r = document.documentElement.style; r.setProperty('--c', s.color); r.setProperty('--t', s.tamano + 'px');"
    + " const t = document.querySelector('.titulo'); t.textContent = s.titulo; t.style.textTransform = s.mayusculas ? 'uppercase' : 'none'; });",
  fields: [
    { key: 'titulo', label: 'Título', type: 'text', default: 'Título de ejemplo' },
    { key: 'color', label: 'Color', type: 'color', default: '#ff0036' },
    { key: 'tamano', label: 'Tamaño del texto', type: 'number', default: 72, min: 24, max: 140, step: 4 },
    { key: 'mayusculas', label: 'En mayúsculas', type: 'toggle', default: false },
  ],
};
const EDITOR = { width: 1190, height: 1400 };

async function personalizados(S, h) {
  const { overlay } = await S.api('POST', '/api/custom-overlays', CUSTOM);
  const ctx = await h.contexto(S.base, EDITOR);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const rec = new h.Rec(page, 'personalizados');
  // The preview is the shell of the overlay; the user's page runs in its sandboxed frame.
  const layer = async () => {
    for (let n = 0; n < 150; n++) {
      const frame = page.frames().find(f => f.url().includes(`/custom/${overlay.id}/frame`));
      if (frame) return frame;
      await h.sleep(100);
    }
    throw new Error('la vista previa no ha cargado la capa');
  };
  const layerText = async text => (await layer()).waitForFunction(
    expected => document.querySelector('.titulo')?.textContent === expected, text, { timeout: 15000 });

  await page.goto(S.base + '/#/overlays');
  await page.waitForSelector('.lv-card:has-text("Marco de ejemplo")', { timeout: 20000 });
  await layerText('Título de ejemplo'); await quiet(page);
  await rec.foto('v021-personalizados-lista', { clip: await clipContent(page, '.lv-card', h), pantalla: 'personalizados.lista',
    accion: 'Abrir Personalizados en el menú Configurar', resultado: 'El listado «Tus personalizados» muestra el ejemplo con su vista previa en vivo y el botón «Nuevo overlay» arriba',
    elementos: { titulo: '.lv-head h1', nuevo: '.lv-head .actions', tarjeta: '.lv-card:has-text("Marco de ejemplo")' }, recortes: ['tarjeta'] });

  await page.locator('.lv-card:has-text("Marco de ejemplo") a.lv-hit').click();
  await page.waitForSelector('[data-settings]', { timeout: 20000 });
  await layerText('Título de ejemplo');
  await h.sleep(900); await quiet(page);
  const VALORES = 'article.panel:has([data-settings])', PREVIEW = 'figure.eg-stage', CAMPOS = 'article.panel:has(textarea[data-code="fields"])';
  // Short enough that the save bar (fixed to the bottom of the editor) sits right under the form once it opens.
  const form = await page.locator(VALORES).boundingBox(); h.assert.ok(form, 'sin caja para el formulario');
  await page.setViewportSize({ width: EDITOR.width, height: Math.ceil(form.y + form.height + 96) }); await h.sleep(500);
  await rec.foto('v021-personalizados-valores', { clip: await clipTo(page, '.lv-slide', VALORES, h), pantalla: 'personalizados.valores',
    accion: 'Abrir el personalizado «Marco de ejemplo»', resultado: 'El formulario «Valores» generado desde los campos declarados (Título, Color, Tamaño del texto, En mayúsculas) y la vista previa con los valores por defecto',
    elementos: { valores: VALORES, vistaPrevia: PREVIEW }, recortes: ['valores', 'vistaPrevia'] });

  await page.locator('#ajuste-titulo').fill('Directo de prueba');
  await page.locator('#ajuste-color').fill('#00c2ff');
  await page.locator('#ajuste-tamano').fill('88');
  await page.locator('[data-field="mayusculas"] label').click();
  await page.waitForSelector('.lv-savebar.is-open'); await h.sleep(500);
  h.assert.equal(await (await layer()).evaluate(() => document.querySelector('.titulo').textContent), 'Título de ejemplo');
  await rec.foto('v021-personalizados-editado', { clip: await clipVisible(page, '.lv-slide', h, 0), pantalla: 'personalizados.valores',
    accion: 'Editar los valores del formulario sin guardar', resultado: 'El formulario muestra los valores nuevos y «Cambios sin guardar»; la vista previa sigue con los valores guardados hasta guardar',
    elementos: { valores: VALORES, vistaPrevia: PREVIEW, guardar: '.lv-savebar.is-open' }, recortes: ['valores'] });

  await page.locator(GUARDAR).click();
  await layerText('Directo de prueba');
  await page.waitForFunction(() => document.querySelector('.lv-dirty')?.textContent === 'Todo guardado');
  await h.sleep(700);
  await rec.foto('v021-personalizados-guardado', { clip: await clipTo(page, '.lv-slide', VALORES, h), pantalla: 'personalizados.valores',
    accion: 'Pulsar Guardar', resultado: 'La vista previa recibe los valores en vivo, sin recargarse: «DIRECTO DE PRUEBA» en azul y más grande',
    elementos: { valores: VALORES, vistaPrevia: PREVIEW }, recortes: ['vistaPrevia'] });

  await page.setViewportSize(EDITOR); await h.sleep(500);
  await page.getByRole('tab', { name: 'Campos' }).click();
  await page.waitForSelector('textarea[data-code="fields"]'); await h.sleep(500);
  await rec.foto('v021-personalizados-campos', { clip: await clipTo(page, '.lv-slide', CAMPOS, h), pantalla: 'personalizados.campos',
    accion: 'Abrir la pestaña «Campos» del código', resultado: 'Los campos declarados como una lista JSON (key, label, type y default), de donde sale el formulario «Valores»',
    elementos: { codigo: CAMPOS }, recortes: ['codigo'] });
  h.assert.deepEqual(errors, []);
  await ctx.close();
}

// ---------- Apariencia › Temas: saved themes ----------
const NORMAL_LOOK = { accent: '#FF0036', accentSoft: '#FF8FA6', platformAccent: true, surfaceStyle: 'gradient', uppercase: true, round: 100 };
const THEMES = [
  { name: 'Neón ficticio', color: '#00C2FF', look: { accent: '#00C2FF', accentSoft: '#9BE7FF', platformAccent: false, surfaceStyle: 'glass', uppercase: false, round: 160 } },
  { name: 'Ámbar ficticio', color: '#FFB300', look: { accent: '#FFB300', accentSoft: '#FFD98A', platformAccent: false, surfaceStyle: 'solid', uppercase: true, round: 40 } },
];

async function prepararTemas(S, h) {
  // Each saved theme is a copy of the active look: shape the look, save it as a theme, then go back to the Normal one.
  for (const theme of THEMES) {
    await S.api('PUT', '/api/config', { theme: theme.look });
    await S.api('POST', '/api/themes/duplicate', { from: 'normal', name: theme.name, avatar: { color: theme.color } });
  }
  await S.api('PUT', '/api/config', { theme: NORMAL_LOOK });
  const saved = await S.api('GET', '/api/themes');
  h.assert.deepEqual(saved.themes.map(item => [item.name, item.active]), [['Normal', true], ['Neón ficticio', false], ['Ámbar ficticio', false]]);
}

async function temas(S, h) {
  await prepararTemas(S, h);
  const ctx = await h.contexto(S.base, { width: 1190, height: 1300 });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const rec = new h.Rec(page, 'temas');
  // The three samples are live pages in iframes: wait until each one has rendered.
  const samples = async () => {
    await page.waitForFunction(() => document.querySelectorAll('.themes-samples iframe').length === 3);
    for (let n = 0; n < 150; n++) {
      const frames = page.frames().filter(f => f.url().includes('previewTheme='));
      if (frames.length >= 3 && await Promise.all(frames.map(f => f.evaluate(() => document.readyState === 'complete' && document.body.innerText.trim().length > 0).catch(() => false))).then(all => all.every(Boolean))) break;
      await h.sleep(100);
    }
    await h.sleep(1800);
  };
  const ROW = id => `[data-theme-row="${id}"]`;
  const E = { lista: '.themes-master', alerta: '[data-theme-alert]', objetivo: '[data-theme-goal]', chat: '[data-theme-chat]', acciones: '.themes-detail .row.tight' };
  // The names in the samples are the app's own demo data (the chat's users and the alert's follower): measured in the page,
  // inside the scaled iframes, so `montaje motion capturar antena --enmascarar` can cover every one of them the same way.
  // Se conservan los grupos que identifican los nombres en cada captura.
  const NOMBRES = {
    'chat-nombres': { marco: '[data-theme-chat] iframe', selector: '.msg .who' },
    'alerta-nombre': { marco: '[data-theme-alert] iframe', selector: '.alert-name' },
  };

  await page.goto(S.base + '/#/apariencia/temas');
  await page.waitForSelector(ROW('ambar-ficticio'), { timeout: 20000 });
  await samples(); await quiet(page);
  await rec.foto('v021-temas-lista', { clip: await clipContent(page, '.themes-detail', h, 6), pantalla: 'apariencia.temas',
    accion: 'Abrir Apariencia › Temas', resultado: 'Temas guardados (3 / 10): el tema activo «Normal» aparece seleccionado con su vista previa de alerta, objetivo y chat',
    elementos: E, recortes: ['lista'], mascaras: NOMBRES });

  await page.locator(ROW('neon-ficticio')).click();
  await page.waitForSelector(`${ROW('neon-ficticio')}.is-selected`);
  await page.waitForFunction(() => document.querySelector('.themes-detail-title p')?.textContent === 'Selección para vista previa · aún no activo');
  await samples(); await quiet(page);
  await rec.foto('v021-temas-vista-previa', { clip: await clipContent(page, '.themes-detail', h, 6), pantalla: 'apariencia.temas',
    accion: 'Seleccionar el tema «Neón ficticio» en la lista', resultado: 'La selección solo previsualiza: el detalle dice «Selección para vista previa · aún no activo» y las muestras usan el aspecto de ese tema',
    elementos: E, recortes: ['alerta'], mascaras: NOMBRES });

  await page.locator('[data-theme-activate]').click();
  await page.waitForSelector(`${ROW('neon-ficticio')} small.is-active`, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-theme-activate]')?.disabled === true);
  h.assert.equal((await S.api('GET', '/api/themes')).themes.find(item => item.active).name, 'Neón ficticio');
  await samples(); await quiet(page);
  await rec.foto('v021-temas-activado', { clip: await clipContent(page, '.themes-detail', h, 6), pantalla: 'apariencia.temas.activar',
    accion: 'Pulsar «Activar» con «Neón ficticio» seleccionado', resultado: 'El tema pasa a «✓ Activo» en la lista y el botón Activar se desactiva: el cambio se aplica en pantalla al momento',
    elementos: E, recortes: ['lista'], mascaras: NOMBRES });
  h.assert.deepEqual(errors, []);
  await ctx.close();
}

// ---------- Widgets: social bar and on-screen messages ----------
const SOCIALS = { label: 'Sígueme', items: [
  { id: 's1', platform: 'twitch', handle: 'canal_ficticio' }, { id: 's2', platform: 'youtube', handle: '@canal_ficticio' },
  { id: 's3', platform: 'x', handle: '@ficticio' }, { id: 's4', platform: 'github', handle: 'ficticio-dev' },
  { id: 's5', platform: 'discord', handle: 'discord.gg/ficticio' }, { id: 's6', platform: 'web', handle: 'ejemplo.test' },
] };
const ROTATOR = { label: 'Aviso', intervalSec: 60, durationSec: 12, order: 'sequential', messages: [
  { id: 'm1', text: 'Gracias por estar en el directo' },
  { id: 'm2', text: 'Cuéntale el directo a un amigo' },
  { id: 'm3', text: 'Mensaje de ejemplo para el widget' },
] };
const WIDGET_PAGE = { width: 1190, height: 1300 };
// At ≤ 560 px the app stacks the three cadence fields, so the «Orden» menu shows its whole text instead of cutting it.
const PHONE_PAGE = { width: 520, height: 1700 };

// The settings page of a widget, with its live preview (an iframe of the same widget in demo mode).
async function widgetPage(S, h, name, preview, viewport = WIDGET_PAGE) {
  const ctx = await h.contexto(S.base, viewport);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(S.base + '/#/widgets/' + name);
  await page.waitForSelector('figure.eg-stage iframe', { timeout: 20000 });
  const frame = async () => {
    for (let n = 0; n < 150; n++) {
      const found = page.frames().find(f => f.url().includes(`/widget/${name}`));
      if (found) return found;
      await h.sleep(100);
    }
    throw new Error('la vista previa no ha cargado el widget');
  };
  await (await frame()).waitForFunction(preview, null, { timeout: 20000 });
  await h.sleep(900); await quiet(page);
  return { ctx, page, errors, frame };
}

async function redes(S, h) {
  await S.api('PUT', '/api/widgets', { socials: SOCIALS });
  const { ctx, page, errors, frame } = await widgetPage(S, h, 'socials', () => document.querySelectorAll('.item').length === 6);
  const rec = new h.Rec(page, 'redes');
  const FORM = 'article.panel:has(h3.sub-h)', E = { fuente: '.browser-source', vistaPrevia: 'figure.eg-stage', formulario: FORM };
  await rec.foto('v021-redes-pagina', { clip: await clipTo(page, '.lv-slide', FORM, h), pantalla: 'widgets.redes-sociales',
    accion: 'Abrir Widgets › Redes sociales', resultado: 'La página del widget: dirección de la fuente de navegador, vista previa en vivo y el formulario con las seis redes ficticias (plataforma y nick), «Añadir red» y CSS propio',
    elementos: E, recortes: ['formulario', 'vistaPrevia'] });

  await page.getByRole('button', { name: 'Añadir red' }).click();
  await page.locator('select[aria-label="Red 7"]').selectOption('kick');
  await page.locator('input[aria-label="Nick 7"]').fill('canal_ficticio');
  await page.waitForSelector('.lv-savebar.is-open'); await h.sleep(500);
  await page.locator(GUARDAR).click();
  await (await frame()).waitForFunction(() => document.querySelectorAll('.item').length === 7, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.lv-dirty')?.textContent === 'Todo guardado');
  await h.sleep(900);
  await rec.foto('v021-redes-nueva', { clip: await clipTo(page, '.lv-slide', FORM, h), pantalla: 'widgets.redes-sociales',
    accion: 'Pulsar «Añadir red», elegir Kick, escribir un nick y guardar', resultado: 'La séptima red aparece en el formulario y, en cuanto se guarda, en la vista previa del widget',
    elementos: E, recortes: ['vistaPrevia'] });
  h.assert.deepEqual(errors, []);
  await ctx.close();

  // The real widget, as the streaming program loads it with ?demo (the configured networks win over the built-in demo ones).
  await S.api('PUT', '/api/widgets', { socials: SOCIALS });
  const live = await h.contexto(S.base, { width: 1600, height: 80 });
  const widget = await live.newPage();
  widget.on('pageerror', e => errors.push(e.message));
  await widget.goto(S.base + '/widget/socials?demo');
  await widget.waitForFunction(() => document.querySelectorAll('.item').length === 6 && document.querySelector('.label')?.textContent === 'Sígueme', null, { timeout: 15000 });
  await h.sleep(600);
  await new h.Rec(widget, 'redes').foto('v021-widget-redes', { clip: { x: 0, y: 0, width: 1600, height: 80 }, omitBackground: true, pantalla: 'widget.redes-sociales',
    accion: 'Abrir /widget/socials?demo con seis redes configuradas', resultado: 'La barra a 1600×80 con la etiqueta «Sígueme» y el icono y el nick de cada plataforma, en el orden configurado',
    elementos: { barra: '#root' }, recortes: ['barra'] });
  h.assert.deepEqual(errors, []);
  await live.close();
}

async function mensajes(S, h) {
  await S.api('PUT', '/api/widgets', { rotator: ROTATOR });
  const { ctx, page, errors } = await widgetPage(S, h, 'rotator', () => document.querySelector('#item.on #text')?.textContent.length > 0, PHONE_PAGE);
  const rec = new h.Rec(page, 'mensajes');
  const FORM = 'article.panel:has(h3.sub-h)';
  await rec.foto('v021-mensajes-pagina', { clip: await clipTo(page, '.lv-slide', FORM, h), pantalla: 'widgets.mensajes-en-pantalla',
    accion: 'Abrir Widgets › Mensajes en pantalla', resultado: 'La página del widget: vista previa en vivo, cadencia (segundos entre mensajes y en pantalla), orden y la lista de tres mensajes ficticios con «Añadir mensaje»',
    elementos: { fuente: '.browser-source', vistaPrevia: 'figure.eg-stage', formulario: FORM }, recortes: ['formulario', 'vistaPrevia'] });
  h.assert.deepEqual(errors, []);
  await ctx.close();

  // The real widget with ?demo rotates every 5 s: first message, then the next one.
  const live = await h.contexto(S.base, { width: 1200, height: 120 });
  const widget = await live.newPage();
  widget.on('pageerror', e => errors.push(e.message));
  await widget.goto(S.base + '/widget/rotator?demo');
  const shown = text => widget.waitForFunction(expected => document.querySelector('#item.on #text')?.textContent === expected, text, { timeout: 20000 });
  const rec2 = new h.Rec(widget, 'mensajes');
  await shown(ROTATOR.messages[0].text); await h.sleep(700);
  await rec2.foto('v021-widget-mensajes-1', { clip: { x: 0, y: 0, width: 1200, height: 120 }, omitBackground: true, pantalla: 'widget.mensajes-en-pantalla',
    accion: 'Abrir /widget/rotator?demo con tres mensajes configurados', resultado: 'La tarjeta con la etiqueta «Aviso» y el primer mensaje de la lista',
    elementos: { tarjeta: '#item' }, recortes: ['tarjeta'] });
  await shown(ROTATOR.messages[1].text); await h.sleep(700);
  await rec2.foto('v021-widget-mensajes-2', { clip: { x: 0, y: 0, width: 1200, height: 120 }, omitBackground: true, pantalla: 'widget.mensajes-en-pantalla',
    accion: 'Esperar a que rote el widget (en demo, cada 5 s)', resultado: 'La tarjeta muestra el segundo mensaje: los mensajes rotan en el orden de la lista',
    elementos: { tarjeta: '#item' }, recortes: ['tarjeta'] });
  h.assert.deepEqual(errors, []);
  await live.close();
}

// Servidor MCP real de la exportación, por stdio. El proceso hijo no hereda la guarda de red del
// arnés: su fetch solo puede llegar a esta instancia, y ANTENA_NO_EMBED impide que arranque otra app.
const MCP_FETCH = `
const fetchReal = globalThis.fetch;
globalThis.fetch = (url, init) => {
  if (new URL(url).origin !== process.env.ANTENA_URL) throw new Error('Origen MCP no permitido');
  return fetchReal(url, { ...init, redirect: 'error' });
};`;
const MCP_TEXTO = 'Alerta editada por MCP';
const MCP_TARJETA = '.alert-card.on .card';

async function conPlazoMcp(trabajo, paso) {
  let reloj;
  try {
    return await Promise.race([trabajo, new Promise((_, reject) => {
      reloj = setTimeout(() => reject(new Error(`Se agotó el plazo MCP: ${paso}.`)), 7000);
    })]);
  } finally { clearTimeout(reloj); }
}

async function conMcp(S, h, usar) {
  h.assert.match(S.base, /^http:\/\/127\.0\.0\.1:\d+$/);
  const { version } = JSON.parse(await readFile(path.join(S.raiz, 'package.json'), 'utf8'));
  const hijo = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(MCP_FETCH)}`, 'src/mcp.mjs'], {
    cwd: S.raiz, env: { ANTENA_URL: S.base, ANTENA_NO_EMBED: '1' }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const cerrado = once(hijo, 'close');
  const prematuro = cerrado.then(([code, signal]) => { throw new Error(`MCP se cerró antes de responder (${signal || code}).`); });
  prematuro.catch(() => {});
  const lineas = createInterface({ input: hijo.stdout });
  const respuestas = lineas[Symbol.asyncIterator]();
  hijo.stdin.on('error', () => {}); // El callback de write informa del error.
  const enviar = msg => new Promise((resolve, reject) => hijo.stdin.write(
    JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n', error => error ? reject(error) : resolve()));
  let id = 0;
  const rpc = async (method, params) => {
    const actual = ++id;
    await conPlazoMcp(enviar({ id: actual, method, params }), method);
    const { value } = await conPlazoMcp(Promise.race([respuestas.next(), prematuro]), method);
    h.assert.ok(value, `MCP sin respuesta para ${method}`);
    const respuesta = JSON.parse(value);
    h.assert.equal(respuesta.id, actual);
    h.assert.ok(respuesta.result, respuesta.error?.message);
    return respuesta.result;
  };
  let correcto = false;
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'captura', version: '1' } });
    h.assert.deepEqual(init.serverInfo, { name: 'antena', version });
    await conPlazoMcp(enviar({ method: 'notifications/initialized' }), 'initialized');
    await usar(async (name, args) => {
      const result = await rpc('tools/call', { name, arguments: args });
      const texto = result.content?.[0]?.text;
      h.assert.ok(!result.isError && texto, `${name}: ${texto || 'sin contenido'}`);
      return JSON.parse(texto);
    });
    correcto = true;
  } finally {
    // Un fallo al cerrar no debe tapar el error original.
    hijo.stdin.end();
    try {
      const [code, signal] = await conPlazoMcp(cerrado, 'cerrar stdio');
      if (correcto) h.assert.deepEqual([code, signal], [0, null]);
    } catch (error) {
      if (correcto) throw error;
    } finally {
      if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill('SIGKILL');
      lineas.close();
    }
  }
}

async function alertaMcp(S, h) {
  const temaActivo = async () => (await S.api('GET', '/api/themes')).themes.find(t => t.active).id;
  const activoAntes = await temaActivo();
  const alertaAntes = (await S.api('GET', '/api/alerts/follow')).config;
  await conMcp(S, h, async llamar => {
    const { theme } = await llamar('crear_tema', { nombre: 'Muestra MCP ficticia' });
    h.assert.equal(theme.active, false);
    const id = encodeURIComponent(theme.id);
    const { alert } = await S.api('GET', `/api/themes/${id}/preview?type=follow`);
    h.assert.notEqual(alert.text, MCP_TEXTO);
    const ctx = await h.contexto(S.base, { width: 1080, height: 600 });
    try {
      const page = await ctx.newPage(), rec = new h.Rec(page, 'mcp');
      const abrir = async texto => {
        h.assert.equal((await page.goto(`${S.base}/overlay?still=follow&previewTheme=${id}`)).status(), 200);
        await page.locator(`${MCP_TARJETA} .alert-name`).getByText(texto, { exact: true }).waitFor();
        h.assert.equal(await page.locator('html').getAttribute('data-tema'), theme.id);
        await page.locator(MCP_TARJETA).evaluate(async card => {
          await document.fonts.ready;
          await Promise.all(card.getAnimations({ subtree: true })
            .filter(a => a.playState === 'running' && Number.isFinite(a.effect.getComputedTiming().endTime) &&
              !a.effect.target?.closest?.('.timer')).map(a => a.finished));
        });
      };
      await abrir(alert.text);
      // El ajuste del texto cambia el alto de la tarjeta: mismo encuadre para poder comparar las dos.
      const clip = await clipVisible(page, MCP_TARJETA, h, 32);
      await rec.foto('mcp-alerta-antes', { clip, omitBackground: true, pantalla: 'mcp-alerta-antes',
        accion: 'Crear un tema inactivo por MCP y abrir su vista previa', resultado: `La alerta de muestra dice «${alert.text}»`,
        elementos: { tarjeta: MCP_TARJETA } });
      await llamar('editar_alerta', { tema: theme.id, tipo: 'follow', cambios: { text: MCP_TEXTO } });
      await abrir(MCP_TEXTO);
      const box = await page.locator(MCP_TARJETA).boundingBox();
      h.assert.ok(box && box.x >= clip.x && box.y >= clip.y && box.x + box.width <= clip.x + clip.width &&
        box.y + box.height <= clip.y + clip.height, 'la tarjeta editada no cabe en el encuadre común');
      await rec.foto('mcp-alerta-despues', { clip, omitBackground: true, pantalla: 'mcp-alerta-despues',
        accion: 'Editar por MCP el texto de la alerta de seguidor y volver a abrir la vista previa', resultado: `La alerta de muestra dice «${MCP_TEXTO}»`,
        elementos: { tarjeta: MCP_TARJETA } });
      h.assert.equal(await temaActivo(), activoAntes);
      h.assert.deepEqual((await S.api('GET', '/api/alerts/follow')).config, alertaAntes);
    } finally { await ctx.close(); }
  });
}

export const secciones = {
  dock, atajos, youtube, seguridad, ademas, entrevista, bienvenida, bienvenidaVuelve, racha,
  regalos, registro, emision, personalizados, temas, redes, mensajes, alertaMcp,
};

// En la exportación de vídeo se usan las fuentes locales y no se solicita su CDN.

export async function prepararTomas({ raiz }) {
  const noPreparada = 'prepararTomas necesita una exportación desechable de Antena preparada para capturas.';
  const exportacion = await realpath(raiz).catch(cause => { throw new Error(noPreparada, { cause }); });
  const paginas = ['public/overlay.html', 'public/widgets/chat.html', 'public/widgets/goal.html',
    'public/widgets/question.html', 'public/widgets/tierlist.html'];
  for (let dir = exportacion; ; dir = path.dirname(dir)) {
    // .git puede ser un directorio o un archivo (worktree enlazado).
    const git = await lstat(path.join(dir, '.git')).catch(cause => {
      if (cause.code !== 'ENOENT') throw new Error(noPreparada, { cause });
    });
    if (git) {
      // Consulta el índice de este checkout sin heredar rutas Git ni lanzar un fsmonitor.
      const env = {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : devNull,
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false',
      };
      for (const name of paginas) {
        try {
          execFileSync('git', ['-C', exportacion, 'ls-files', '--error-unmatch', '--', name], {
            env, stdio: 'ignore', timeout: 3000,
          });
        } catch (cause) {
          if (cause.status === 1 && cause.code === undefined && cause.signal === null) continue;
          throw new Error(noPreparada, { cause });
        }
        throw new Error('prepararTomas no puede modificar un checkout Git. Usa una exportación desechable fuera del checkout.');
      }
      break;
    }
    if (dir === path.dirname(dir)) break;
  }

  const cdn = /^[ \t]*<link\b[^>\r\n]*href="https:\/\/fonts\.(?:googleapis|gstatic)\.com(?:\/[^"]*)?"[^>\r\n]*>\r?\n/gm;
  const cambios = [];
  for (const name of paginas) {
    const file = path.join(exportacion, name);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.nlink > 1 || await realpath(file) !== file) throw new Error('Se esperaba un archivo regular sin enlaces.');
      const before = await readFile(file, 'utf8');
      const after = before.replace(cdn, '');
      if (after !== before) {
        await access(file, constants.W_OK);
        cambios.push([file, after]);
      }
    } catch (cause) {
      throw new Error(`${noPreparada} Revisa ${name}.`, { cause });
    }
  }
  for (const [file, after] of cambios) await writeFile(file, after);
}

const FONDO_VIDEO = 'html { background:#15171c }'; // MP4 no conserva la transparencia de las fuentes.

const grabaciones = {
  async 'alerta-overlay'(S, page, h) {
    await page.goto(S.base + '/overlay?mute&debug');
    await esperarOverlay(S, h, 30);
    await h.sleep(700);
    const user = 'Visita de prueba';
    const { ok } = await S.api('POST', '/api/simulate', { type: 'follow', vars: { user, platform: 'twitch' } });
    h.assert.equal(ok, true);
    await page.locator('.alert-card.on .alert-name').filter({ hasText: user }).waitFor();
  },
  async 'temas-en-vivo'(S, page, h) {
    await prepararTemas(S, h);
    const muestra = page.frameLocator('[data-theme-alert] iframe').locator('.alert-name');
    const neon = page.locator('[data-theme-row="neon-ficticio"]');
    await page.goto(S.base + '/#/apariencia/temas');
    await page.locator('[data-theme-row="normal"] .is-active').waitFor();
    await muestra.waitFor();
    await h.sleep(1300);
    await neon.click();
    await page.locator('[data-look-accent="#00C2FF" i]').waitFor();
    await muestra.waitFor();
    await h.sleep(1800);
    await page.getByRole('button', { name: 'Activar', exact: true }).click();
    await neon.locator('.is-active').waitFor();
    h.assert.equal((await S.api('GET', '/api/themes')).themes.find(item => item.active).name, 'Neón ficticio');
  },
  async 'widget-rotador'(S, page) {
    await S.api('PUT', '/api/widgets', { rotator: { ...ROTATOR, css: FONDO_VIDEO } });
    await page.goto(S.base + '/widget/rotator?demo');
    for (const { text } of ROTATOR.messages.slice(0, 2))
      await page.locator('#item.on #text').filter({ hasText: text }).waitFor();
  },
  async 'chat-demo'(S, page, h) {
    await S.api('PUT', '/api/widgets', { chat: { css: FONDO_VIDEO } });
    await page.goto(S.base + '/widget/chat');
    await page.locator('#root[data-anim-in]').waitFor({ state: 'attached' });
    // Antena treats a leading ! or ¡ as a command, which the widget hides by default.
    const mensajes = [
      { user: 'Demo Uno', text: 'Arranca el directo de prueba', platform: 'twitch' },
      { user: 'Demo Dos', text: 'Se ve el chat en pantalla', platform: 'youtube' },
      { user: 'Demo Tres', text: 'Saludos desde el chat de prueba', platform: 'twitch' },
    ];
    for (const msg of mensajes) {
      await h.sleep(1250);
      h.assert.equal((await S.api('POST', '/api/chat/simulate', msg)).ok, true);
      await page.locator('.msg .text').filter({ hasText: msg.text }).waitFor({ timeout: 2000 });
    }
  },
  async 'widget-pregunta'(S, page, h) {
    await S.api('PUT', '/api/interactive/config', { questions: { confirmInChat: false, css: FONDO_VIDEO } });
    await page.goto(S.base + '/widget/question');
    await page.locator('html[data-tema]').waitFor({ state: 'attached' });
    const tarjeta = page.locator('#q.on');
    const preguntar = async (user, platform, text) => {
      const { ok } = await S.api('POST', '/api/chat/simulate', { user, platform, text: `!pregunta ${text}` });
      h.assert.equal(ok, true);
    };
    const destacar = async text => {
      await S.api('POST', '/api/questions/show', {});
      await tarjeta.locator('#text').getByText(text, { exact: true }).waitFor();
    };
    const primera = '¿Cómo eliges qué enseñar primero?', segunda = '¿Qué micro usas para el directo?';
    await h.sleep(1100);
    await preguntar('Demo Uno', 'twitch', primera);
    await destacar(primera);
    await h.sleep(2000);
    await preguntar('Demo Dos', 'youtube', segunda);
    await tarjeta.locator('#count').getByText('1 en cola', { exact: true }).waitFor();
    await h.sleep(1800);
    await destacar(segunda);
  },
  async 'widget-tierlist'(S, page, h) {
    const puestos = [['Cámara', 's'], ['Micro', 'a'], ['Luz', 'b'], ['Brazo', 'c'], ['Fondo', 'd']];
    await S.api('PUT', '/api/interactive/config', { tierlist: { css: FONDO_VIDEO } });
    const { tierlist } = await S.api('POST', '/api/tierlists', { title: 'Mi equipo', items: puestos.map(([item]) => item) });
    await page.goto(S.base + '/widget/tierlist');
    const contador = page.locator('#board.on #hint');
    await contador.getByText('0 / 5 colocados', { exact: true }).waitFor();
    for (const [item, tier] of puestos) {
      await h.sleep(1250);
      await S.api('POST', `/api/tierlists/${encodeURIComponent(tierlist.id)}/place`, { item, tier });
      await page.locator(`#rows .tier-${tier} .chip`).getByText(item, { exact: true }).waitFor();
    }
    await contador.getByText('5 / 5 colocados', { exact: true }).waitFor();
  },
};

// Los datos de las tomas se publican en el manifiesto; el módulo solo define sus acciones.
const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
export const tomas = Object.fromEntries(Object.entries(grabaciones).map(([id, grabar]) =>
  [id, { ...manifest.tomas[id], grabar }]));
