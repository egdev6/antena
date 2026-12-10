import { post } from './api';
import { live, useLive } from './live';
import { guard } from './ui';

export function MeldRetry({ className = 'eg-btn eg-btn--ghost eg-btn--sm' }: { className?: string }) {
  const { state, obs, offline } = useLive(s => ({
    state: s.status.meld?.state,
    obs: (s.status.program?.kind ?? s.config.program?.kind) === 'obs',
    offline: live.failed,
  }));
  if (obs || offline || state === 'conectado') return null;
  return <button type="button" className={className} disabled={state === 'buscando'}
    onClick={guard(() => post('/api/meld/retry'))}>Reintentar ahora</button>;
}
