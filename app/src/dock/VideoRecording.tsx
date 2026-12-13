import { useEffect, useRef, useState } from 'react';
import { post } from '../lib/api';
import { live, useLive } from '../lib/live';
import type { MeldStatus } from '../lib/types';
import { cx } from '../lib/ui';

type Action = 'start' | 'stop';
type VideoStatus = { phase: 'idle' | 'starting' | 'recording' | 'stopping'; notice: string | null };

function videoState(meld: MeldStatus | undefined, offline: boolean) {
  const video = meld?.videoRecording as VideoStatus | undefined;
  const phase = video?.phase ?? 'idle';
  const pending = phase === 'starting' || phase === 'stopping';
  const owned = phase === 'recording' || phase === 'stopping';
  const active = owned && meld?.recordingKnown === true && meld.recording === true;
  const reason = offline ? 'Sin conexión con antena.'
    : meld?.state !== 'conectado' ? 'El programa de emisión no está conectado.'
    : meld.streamingKnown === true && meld.streaming === true ? 'No se puede grabar un vídeo mientras estás en directo.'
    : meld.streamingKnown !== true || meld.recordingKnown !== true ? 'El programa de emisión no informa del estado de emisión y grabación.'
    : meld.recording && !owned && !pending ? 'Hay una grabación iniciada fuera de este control.' : '';
  return { action: (owned ? 'stop' : 'start') as Action, active, phase, pending, reason, notice: video?.notice ?? '' };
}

/** Control separado de la emisión: solo el estado confirmado del servidor se presenta como grabación. */
export function VideoRecording() {
  const meld = useLive(s => s?.status?.meld);
  const offline = useLive(() => live.failed);
  const video = videoState(meld, offline);
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const disabled = !!video.reason || video.pending || sending;
  const valid = !disabled && confirm === video.action;
  const dismiss = () => { dialog.current?.close(); setConfirm(null); trigger.current?.focus(); };
  useEffect(() => {
    if (confirm && dialog.current) { dialog.current.showModal(); cancel.current?.focus(); }
  }, [confirm]);

  const request = async (action: Action) => {
    const current = videoState(live.state?.status?.meld, live.failed);
    if (sending || current.pending || current.reason || current.action !== action) return;
    dismiss(); setSending(true); setError('');
    try { await post('/api/program/video-recording', { action }); }
    catch (err) { setError(err instanceof Error ? err.message : 'No se pudo solicitar la grabación.'); }
    finally { setSending(false); }
  };

  const label = video.phase === 'starting' ? 'Iniciando grabación…' : video.phase === 'stopping' ? 'Deteniendo grabación…'
    : video.action === 'stop' ? 'Detener grabación' : 'Grabar vídeo';
  return <section className="d-card d-stream" aria-label="Grabación de vídeo">
    <div className="d-card-h">Vídeo <span className="d-meta">{video.active ? 'Grabando vídeo' : 'Grabación sin emitir'}</span></div>
    <button ref={trigger} type="button" className={cx('d-btn', video.action === 'start' && 'pri')} disabled={disabled}
      title={video.reason || undefined} onClick={() => { setError(''); setConfirm(video.action); }}>{label}</button>
    {video.reason && <p className="d-muted">{video.reason}</p>}
    <p className="d-stream-notice" role="status">{error || video.notice}</p>
    {confirm && <dialog ref={dialog} className="d-confirm" aria-labelledby="d-video-title" aria-describedby="d-video-description"
      onCancel={event => { event.preventDefault(); dismiss(); }}>
      <h2 id="d-video-title">{confirm === 'start' ? '¿Grabar vídeo?' : '¿Detener la grabación?'}</h2>
      <p id="d-video-description">{confirm === 'start'
        ? 'Esto inicia una grabación sin emitir en directo y registra los cambios de bloque del teleprompter.'
        : 'Esto detiene la grabación de vídeo y cierra su toma del teleprompter.'}</p>
      {!valid && <p className="d-muted">{video.reason || 'El estado de grabación ha cambiado. Cancela y compruébalo.'}</p>}
      <div className="d-row d-confirm-actions">
        <button ref={cancel} type="button" className="d-btn sm" data-cancel-video onClick={dismiss}>Cancelar</button>
        <button type="button" className="d-btn sm pri" data-confirm-video disabled={!valid} onClick={() => void request(confirm)}>
          {confirm === 'start' ? 'Sí, grabar vídeo' : 'Sí, detener grabación'}
        </button>
      </div>
    </dialog>}
  </section>;
}
