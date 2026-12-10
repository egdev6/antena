// La API pública de Meld solo informa booleanos, no la identidad de una grabación.
// Se conserva propiedad únicamente durante la conexión y operación observadas.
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

export function createMeldRecording({ meld, enabled, timers = { setTimeout, clearTimeout } }) {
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
  meld.on?.('controlCommand', () => { if (!sendingOwn) discard(); });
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
