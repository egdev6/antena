// Adapt the validated final metrics snapshot to the generic ingest vocabulary.
const NAMES = {
  viewers_average: 'avg_concurrent_viewers',
  viewers_peak: 'peak_concurrent_viewers',
  chat_unique_chatters: 'unique_chatters',
  chat_messages_per_minute: 'messages_per_minute',
};
const identifier = id => typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id;
// The legacy export already normalizes ISO instants; the ingest contract also requires a four-digit year.
const supportedInstant = value => /^\d{4}-/.test(value);

export function metricsIngestDocument({ session, metrics }) {
  const { startedAt, endedAt, platforms, scheduledEventId } = session;
  if (!supportedInstant(startedAt) || !supportedInstant(endedAt)) return null;
  if (scheduledEventId !== undefined && !identifier(scheduledEventId))
    return { error: 'scheduledEventId: identificador no compatible con la ingesta genérica.' };
  const streams = [];
  for (const { platform, externalId } of platforms) {
    if (externalId === null) continue;
    if (!identifier(externalId)) return { error: 'externalId: identificador no compatible con la ingesta genérica.' };
    streams.push({ platform, externalId });
  }
  const measurements = [], gaps = [];
  for (const row of metrics) {
    const metric = NAMES[row.metric];
    if (!metric) continue; // The total chat message count has no generic ingest metric.
    const { platform, value, unit, capturedAt, coverage } = row;
    if (value === null) gaps.push({ platform, metric, reason: 'not_available', detectedAt: capturedAt });
    else {
      const chat = coverage.basis === 'platform_presence';
      const complete = !chat && coverage.ratio === 1;
      const coverageNote = chat ? 'cobertura del listener no medida' : complete ? null
        : `muestras de espectadores: ${coverage.coveredSeconds} s de ${coverage.liveSeconds} s`;
      measurements.push({ platform, metric, unit, value, capturedAt, coverage: complete ? 'complete' : 'partial', coverageNote });
    }
  }
  return { document: {
    schema: 'cadencia.metrics-ingest', version: 1, source: 'antena',
    session: { startedAt, endedAt, streams, ...(scheduledEventId === undefined ? {} : { scheduledEventId }) },
    measurements, gaps,
  } };
}
