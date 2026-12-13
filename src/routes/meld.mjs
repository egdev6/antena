// Rutas de Meld remoto: estado, conexión y control de escenas, capas, efectos,
// comandos, eventos, pistas, media y propiedades (/api/meld*). Tercer corte del
// patrón de rutas por áreas (#71, #107, #119).
//
// El módulo exporta una única función registerMeldRoutes(ctx) que registra sus rutas
// llamando a route(method, pattern, fn) del ctx, en el mismo punto y orden donde
// estaban en server.mjs. ctx recibe: instancias vivas (store, meld) y la closure
// scheduleLayerHide de createApp (ocultado diferido de capas, #119: se queda en
// server.mjs porque es la cola de tareas que vigila el apagado). Las constantes del
// área (MELD_COMMANDS, MELD_STREAM_EVENTS) vienen de src/programs; httpError de
// src/http-util.mjs (se aceptan por ctx por compatibilidad con los tests).
import { MELD_COMMANDS, MELD_STREAM_EVENTS } from '../programs/index.mjs';
import { httpError as httpErrorBase } from '../http-util.mjs';
import { validatePath } from '../config-schema.mjs';
import { createMeldRecording } from '../meld-recording.mjs';

// El cuerpo ya es JSON válido. Solo se cuentan claves del objeto superior, decodificando
// escapes ("\\u0061ction" también es "action"); los strings y objetos anidados no cuentan.
function repeatedStreamKey(raw = '') {
  let depth = 0, key = false;
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      const start = i++;
      for (; i < raw.length; i++) {
        if (raw[i] === '\\') { i++; continue; }
        if (raw[i] === '"') break;
      }
      if (depth === 1 && key) {
        const name = JSON.parse(raw.slice(start, i + 1));
        if (seen.has(name)) return name;
        seen.add(name);
        key = false;
      }
    } else if (ch === '{' || ch === '[') {
      depth++;
      if (depth === 1 && ch === '{') key = true;
    } else if (ch === '}' || ch === ']') depth--;
    else if (ch === ',' && depth === 1) key = true;
  }
  return null;
}

const STREAM_PENDING_MS = 20000;

export function registerMeldRoutes({ route: register, store, meld, scheduleLayerHide, httpError = httpErrorBase, now = () => performance.now(), recordingTimers, videoRecording }) {
  // Permanent aliases share the exact handler and all per-instance state.
  const route = (method, pattern, handler) => {
    register(method, pattern, handler);
    register(method, pattern.replace('/api/meld', '/api/program'), handler);
  };
  const recording = createMeldRecording({ meld, enabled: () => store.config.program.recordOnStart === true,
    timers: recordingTimers, observeControl: videoRecording?.observeControl });
  const needMeld = () => { if (!meld.connected) throw httpError(409, 'El programa de emisión no está conectado. Conéctalo en Conexiones.'); };
  // Por instancia, compartido entre todos los clientes HTTP; no se borra al desconectar.
  const pending = new Map();
  meld.on?.('status', st => {
    if (st.state !== 'conectado' || st.streamingKnown !== true) return;
    for (const action of pending.keys()) if (st.streaming === (action === 'start')) pending.delete(action);
  });
  const enableMeld = url => store.patchConfig({ meld: { enabled: true, ...(url ? { url } : {}) } });
  route('GET', '/api/meld', async () => ({ status: meld.status, ...meld.session(), commands: MELD_COMMANDS, events: MELD_STREAM_EVENTS }));
  route('POST', '/api/meld/connect', async ({ url } = {}) => {
    if (store.config.program?.kind === 'obs') {
      if (url) {
        const [error] = validatePath('obs.url', url);
        if (error) throw httpError(400, error.message);
        await store.patchConfig({ obs: { url } });
      }
      meld.stop(); meld.start(store.config.obs.url); return meld.status;
    }
    await enableMeld(url); meld.stop(); meld.start(store.config.meld.url); return meld.status;
  });
  const needMeldSelected = () => {
    if (store.config.program?.kind === 'obs') throw httpError(409, 'Meld no es el programa de emisión seleccionado.');
  };
  let enablingMeld;
  route('POST', '/api/meld/retry', async () => {
    needMeldSelected();
    // Una acción explícita puede reactivar Meld. Una vez activo, no se reescribe la configuración.
    if (!store.config.meld.enabled && !enablingMeld) enablingMeld = enableMeld().finally(() => { enablingMeld = null; });
    if (enablingMeld) {
      await enablingMeld;
      needMeldSelected();
    }
    if (store.config.meld.enabled) meld.retryNow(store.config.meld.url);
    return meld.status;
  });
  route('POST', '/api/meld/disconnect', async () => {
    if (store.config.program?.kind !== 'obs') await store.patchConfig({ meld: { enabled: false } });
    meld.stop(); return meld.status;
  });
  route('POST', '/api/meld/scene', async ({ scene }) => { needMeld(); const s = await meld.showScene(scene); return { scene: s.name }; });
  route('POST', '/api/meld/layer', async ({ scene, layer, visible, seconds }) => {
    needMeld();
    const vis = visible === undefined ? undefined : !!visible;
    const f = await meld.setLayer(scene, layer, vis);
    if (Number(seconds) > 0 && vis !== false) scheduleLayerHide(f.scene.id, f.layer.id, Number(seconds) * 1000);
    return { scene: f.scene.name, layer: f.layer.name };
  });
  route('POST', '/api/meld/effect', async ({ scene, layer, effect }) => { needMeld(); await meld.toggleEffect(scene, layer, effect); return { ok: true }; });
  route('POST', '/api/meld/stream', async (body, _unused, _url, req) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        !Object.hasOwn(body, 'action') || !['start', 'stop'].includes(body.action) ||
        Object.keys(body).some(key => key !== 'action' && (key !== 'record' || body.record !== true)))
      throw httpError(400, 'Indica una acción válida: start o stop.');
    const repeated = repeatedStreamKey(req?.rawBody);
    if (repeated !== null) {
      const label = repeated === 'action' ? 'La acción' : 'La opción «record»';
      throw httpError(400, `${label} no puede repetirse en el mismo JSON.`);
    }
    needMeld();
    // Un valor ausente no es una confirmación de que Meld no emite.
    const streaming = meld.status.streamingKnown ? meld.status.streaming : null;
    if (body.action === 'start' && streaming === true) throw httpError(409, 'El programa de emisión ya está emitiendo.');
    if (body.action === 'stop' && streaming === false) throw httpError(409, 'El programa de emisión no está emitiendo.');
    const current = now(), deadline = pending.get(body.action);
    if (deadline !== undefined && deadline > current) throw httpError(409, 'Ya hay una orden pendiente de confirmación del programa de emisión.');
    // Reservar antes del primer await: dos clientes no pueden enviar la misma orden.
    // Si falla la respuesta, pudo haberse enviado; se conserva hasta confirmar o agotar el plazo.
    pending.set(body.action, current + STREAM_PENDING_MS);
    // Toda parada conserva la gestión de la grabación propia; el inicio requiere permiso.
    const manageRecording = body.action === 'stop' || body.record === true;
    const intent = manageRecording ? recording.begin(body.action, streaming) : null;
    const command = body.action === 'start' ? 'meld.startStreamingAction' : 'meld.stopStreamingAction';
    try {
      if (manageRecording) await recording.streamCommand(command);
      else await meld.command(command); // Un inicio manual no hereda un intento anterior.
    } catch (error) { recording.streamFailed(intent, body.action); throw error; }
    return { requested: body.action, streaming };
  });
  route('POST', '/api/meld/command', async ({ command }) => { needMeld(); await meld.command(command); return { ok: true }; });
  route('POST', '/api/meld/event', async ({ event, amount }) => { needMeld(); await meld.streamEvent(event, amount ? { amount: Number(amount) } : undefined); return { ok: true }; });
  route('POST', '/api/meld/track', async ({ track, action = 'mute', gain }) => { needMeld(); if (action === 'gain') await meld.setGain(track, gain); else await meld.toggleMute(track); return { ok: true }; });
  route('POST', '/api/meld/media', async ({ layer, command = 'play', seconds }) => { needMeld(); await meld.media(layer, command, seconds); return { ok: true }; });
  route('POST', '/api/meld/property', async ({ id, property, value }) => { needMeld(); await meld.setProperty(id, property, value); return { ok: true }; });
  route('POST', '/api/meld/call', async ({ method, args = [] }) => { needMeld(); return { result: await meld.call(method, ...args) }; });

  register('POST', '/api/program/video-recording', async (body, _unused, _url, req) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        !Object.hasOwn(body, 'action') || !['start', 'stop'].includes(body.action) || Object.keys(body).length !== 1)
      throw httpError(400, 'Indica una acción válida: start o stop.');
    if (repeatedStreamKey(req?.rawBody) !== null)
      throw httpError(400, 'La acción no puede repetirse en el mismo JSON.');
    needMeld();
    if (pending.get('start') > now())
      throw httpError(409, 'Ya hay una orden pendiente de confirmación del programa de emisión.');
    return videoRecording.request(body.action);
  });
}
