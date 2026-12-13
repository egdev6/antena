// La API pública de Meld solo informa booleanos, no la identidad de una grabación.
// Se conserva propiedad únicamente durante la conexión y operación observadas.
import { httpError } from './http-util.mjs';

const CONFIRM_MS = 20000;
const STREAM_START_CONFIRM_MS = 120000;
const STREAM_START_TIMEOUT = 'El directo no se confirmó a tiempo: no se inició la grabación. Comprueba la grabación.';
const STREAM_START_UNCERTAIN = 'No se pudo comprobar el estado del directo: no se inició la grabación. Comprueba la grabación.';
const START_FAILED = 'No se pudo iniciar la grabación en el programa de emisión. Comprueba la grabación.';
const STOP_FAILED = 'No se pudo detener la grabación en el programa de emisión. Comprueba la grabación.';
const START_TIMEOUT = 'El programa de emisión no confirmó el inicio de la grabación. Comprueba la grabación.';
const STOP_TIMEOUT = 'El programa de emisión no confirmó el fin de la grabación. Comprueba la grabación.';
const UNKNOWN = 'El programa de emisión no informa si está grabando. Comprueba la grabación en el programa de emisión.';
const STOP_UNCERTAIN = 'No se pudo comprobar si detener la grabación. Comprueba la grabación en el programa de emisión.';

export function createMeldRecording({ meld, enabled, timers = { setTimeout, clearTimeout }, observeControl = () => {} }) {
  let operation = null, sendingOwn = false;
  const now = () => (timers.now ? timers.now() : Date.now());
  const sendOwn = command => {
    sendingOwn = true;
    try { return meld.command(command); } finally { sendingOwn = false; }
  };
  const clear = () => {
    if (operation?.timer) timers.clearTimeout(operation.timer);
    operation = null;
  };
  const warning = message => {
    if (meld.status.recordingWarning !== message) meld.setStatus({ recordingWarning: message });
  };
  const discard = message => { clear(); if (message) warning(message); };
  const arm = (op, message) => {
    if (op.timer) timers.clearTimeout(op.timer);
    const streamStart = op.phase === 'stream-start';
    op.timer = timers.setTimeout(() => {
      if (operation === op) discard(streamStart && !enabled() ? null : message);
    }, streamStart ? STREAM_START_CONFIRM_MS : CONFIRM_MS);
    op.timer.unref?.();
  };
  const settled = op => {
    if (operation !== op || !op.acknowledged || !op.confirmed) return;
    if (op.phase === 'starting') {
      if (!meld.connected || meld.status.streamingKnown !== true || meld.status.streaming !== true ||
          meld.status.recordingKnown !== true || meld.status.recording !== true) return discard(START_FAILED);
      if (op.timer) timers.clearTimeout(op.timer);
      op.timer = null; op.phase = 'owned';
    } else if (op.phase === 'stopping') clear();
  };
  const command = (op, action) => {
    op.phase = action === 'start' ? 'starting' : 'stopping';
    op.acknowledged = false; op.confirmed = false;
    const failed = action === 'start' ? START_FAILED : STOP_FAILED;
    arm(op, action === 'start' ? START_TIMEOUT : STOP_TIMEOUT);
    try {
      Promise.resolve(sendOwn(action === 'start' ? 'meld.startRecordingAction' : 'meld.stopRecordingAction'))
        .then(() => { if (operation === op) { op.acknowledged = true; settled(op); } },
          () => { if (operation === op) discard(failed); });
    } catch { if (operation === op) discard(failed); }
  };
  const onStatus = st => {
    const op = operation;
    if (!op) return;
    const connected = st.state === 'conectado';
    const streamKnown = connected && st.streamingKnown === true;
    if (op.phase === 'stream-start') {
      // Una grabación ya activa en cualquier momento previo nunca pasa a ser nuestra.
      if (connected && st.recordingKnown === true && st.recording === true) return discard();
      if (!streamKnown) return discard(enabled() ? STREAM_START_UNCERTAIN : null);
      if (st.streaming !== true) return;
      if (!enabled()) return discard();
      // The status event can be handled after the deadline but before the timer callback runs.
      if (now() >= op.deadline) return discard(STREAM_START_TIMEOUT);
      if (st.recordingKnown !== true) return discard(UNKNOWN);
      return command(op, 'start');
    }
    if (!streamKnown) {
      return discard(op.phase === 'starting' ? START_FAILED : op.phase === 'stopping' ? STOP_FAILED : op.phase === 'stream-stop' ? STOP_UNCERTAIN : null);
    }
    if (op.phase === 'starting') {
      if (!st.streaming || st.recordingKnown !== true) return discard(START_FAILED);
      if (op.confirmed && !st.recording) return discard();
      if (st.recording) { op.confirmed = true; settled(op); }
      return;
    }
    if (op.phase === 'owned' || op.phase === 'stream-stop') {
      // El fin externo, una parada manual o un dato desconocido revocan la propiedad.
      if (st.recordingKnown !== true) return discard(op.phase === 'stream-stop' ? STOP_UNCERTAIN : null);
      if (!st.recording) return discard();
      if (!st.streaming) {
        if (op.phase === 'stream-stop') return command(op, 'stop');
        return discard();
      }
      return;
    }
    if (op.phase === 'stopping') {
      if (st.streaming || st.recordingKnown !== true) return discard(STOP_FAILED);
      if (op.confirmed && st.recording) return discard();
      if (!st.recording) { op.confirmed = true; settled(op); }
    }
  };
  meld.on?.('status', onStatus);
  // También pasan por aquí comandos genéricos, atajos y acciones del motor. Se revoca
  // antes del RPC: esperar al cambio booleano dejaría una carrera con el fin del directo.
  meld.on?.('controlCommand', () => {
    if (!sendingOwn) discard();
    observeControl();
  });
  return {
    streamCommand: sendOwn,
    // Solo se llama después de validar y reservar la guarda compartida de /stream,
    // antes de esperar el RPC: el evento de Meld puede adelantarse a su respuesta.
    begin(action, streaming) {
      const previous = operation;
      if (action === 'stop' && streaming === true && previous?.phase === 'owned') {
        previous.phase = 'stream-stop';
        arm(previous, STOP_UNCERTAIN); // sin confirmación de emisión no hay permiso para parar la grabación
        return previous;
      }
      discard(previous?.phase === 'starting' ? START_FAILED : previous?.phase === 'stopping' ? STOP_FAILED : null);
      if (action !== 'start' || streaming !== false || !enabled()) return null;
      if (meld.status.recordingKnown === true && meld.status.recording === true) return null;
      const op = { phase: 'stream-start', timer: null, deadline: now() + STREAM_START_CONFIRM_MS };
      operation = op;
      if (meld.status.recordingWarning) warning(null);
      arm(op, STREAM_START_TIMEOUT);
      return op;
    },
    streamFailed(op, action) {
      if (!op || operation !== op) return;
      // Una propiedad ya confirmada y una parada posterior no dependen del RPC
      // tardío de inicio. Tampoco se cancela una orden de grabación ya detenida.
      if (action === 'start' && (op.phase === 'stream-start' || op.phase === 'starting'))
        discard(op.phase === 'starting' ? START_FAILED : null);
      else if (action === 'stop' && op.phase === 'stream-stop') discard(STOP_UNCERTAIN);
    },
  };
}

// La orden de grabación sin emisión tiene su propia intención. No reutiliza ni
// adquiere propiedad sobre las grabaciones de «Grabar al iniciar directo».
export function createVideoRecording({ program, takes, onChange, timers = { setTimeout, clearTimeout } }) {
  let pending = null, owner = null, sending = false, closed = false, notice = null;
  const target = () => program.raw ?? program;
  const now = () => timers.now?.() ?? performance.now();
  const knownRecording = st => st.recordingKnown === true && typeof st.recording === 'boolean';
  const knownIdle = st => st.streamingKnown === true && st.streaming === false;
  const clear = (message = null) => {
    if (pending) timers.clearTimeout(pending.timer);
    pending = null; notice = message;
    takes.discard();
  };
  const expire = () => clear(pending.action === 'start' ? START_TIMEOUT : STOP_TIMEOUT);
  const settleStart = request => {
    if (!request.acknowledged || !request.confirmed) return false;
    takes.commit();
    if (!request.ended) owner = request.target;
    clear();
    return true;
  };
  const observeTake = (st, source) => {
    if (st.state !== 'conectado' || target() !== source) {
      takes.end(false);
      return true;
    }
    if (knownRecording(st) && st.recording === false) {
      takes.end(true);
      return true;
    }
    // La emisión solo veta el inicio. Una toma en curso sigue a la grabación.
    takes.observe(knownRecording(st) && st.recording === true);
    return false;
  };
  const onStatus = st => {
    if (closed) return;
    const request = pending;
    if (request) {
      if (now() >= request.deadline) expire();
      else if (request.confirmed) {
        if (!request.ended) request.ended = observeTake(st, request.target);
      } else if (st.state !== 'conectado' || !knownRecording(st) || !knownIdle(st) || target() !== request.target) clear();
      else if (st.recording === (request.action === 'start')) {
        if (request.action === 'start') {
          request.confirmed = true;
          takes.begin();
          settleStart(request);
        } else clear();
      }
    }
    if (owner && observeTake(st, owner)) owner = null;
  };

  return {
    observe: onStatus,
    observeControl() {
      if (sending || !pending || pending.confirmed) return;
      clear(); onChange();
    },
    status() {
      const phase = pending ? (pending.action === 'start' ? 'starting' : 'stopping') : owner ? 'recording' : 'idle';
      return phase === 'idle' && notice === null ? undefined : { phase, notice };
    },
    async request(action) {
      if (closed) throw httpError(409, 'Antena está cerrando.');
      const st = program.status;
      if (st.streamingKnown === true && st.streaming === true)
        throw httpError(409, 'No se puede grabar un vídeo mientras estás en directo.');
      if (!knownIdle(st) || !knownRecording(st))
        throw httpError(409, 'El programa de emisión no informa del estado de emisión y grabación.');
      if (pending) throw httpError(409, 'Ya hay una orden de grabación pendiente de confirmación.');
      if (action === 'start' && st.recording) throw httpError(409, 'El programa de emisión ya está grabando.');
      if (action === 'stop' && (!owner || !st.recording)) throw httpError(409, 'No hay una grabación de vídeo del dock que detener.');
      const request = { action, target: target(), deadline: now() + CONFIRM_MS };
      request.timer = timers.setTimeout(() => { if (pending === request) { expire(); onChange(); } }, CONFIRM_MS);
      request.timer.unref?.();
      // Reservar antes del RPC (su aviso de estado puede llegar antes que la respuesta).
      pending = request; notice = null;
      onChange();
      try {
        let rpc;
        sending = true;
        try { rpc = program.command(action === 'start' ? 'meld.startRecordingAction' : 'meld.stopRecordingAction'); }
        finally { sending = false; }
        await rpc;
      } catch (error) {
        if (pending === request) { clear(); onChange(); }
        throw error;
      }
      if (action === 'start' && pending === request) {
        if (now() >= request.deadline) { expire(); onChange(); }
        else {
          request.acknowledged = true;
          if (settleStart(request)) onChange();
        }
      }
      return { requested: action, recording: st.recording };
    },
    close() {
      closed = true; clear(); owner = null;
      return takes.close();
    },
  };
}
