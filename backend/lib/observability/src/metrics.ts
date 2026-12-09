import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

export interface Metrics {
  registry: Registry;
  httpRequestDuration: Histogram<'method' | 'route' | 'status'>;
}

/** A fresh registry with default process metrics (prefix `ahal_`) and the HTTP latency histogram. */
export function createMetrics(service: string): Metrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry, prefix: 'ahal_' });
  const httpRequestDuration = new Histogram({
    name: 'ahal_http_request_duration_seconds',
    help: 'HTTP request duration by route and status.',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
    registers: [registry],
  });
  // TODO(B6/B9): per-stage analysis timings, queue depth, UNRESOLVED rate, check latency (Contract.md S04).
  return { registry, httpRequestDuration };
}

/** The outcome tracker's completeness metrics (B8, ADR 0018). */
export interface OutcomeMetrics {
  /** Outcome windows not closed 24 h after they were due, per the last completeness check. */
  windowsOverdue: Gauge;
  /** Windows closed (complete data, outcomes final). */
  windowsClosed: Counter;
}

/** On the given registry, or a registry of their own (the worker has no /metrics endpoint before B9). */
export function createOutcomeMetrics(registry: Registry = new Registry()): OutcomeMetrics {
  return {
    windowsOverdue: new Gauge({
      name: 'ahal_outcome_windows_overdue',
      help: 'Outcome windows not closed 24 h after closes_at (last completeness check).',
      registers: [registry],
    }),
    windowsClosed: new Counter({
      name: 'ahal_outcome_windows_closed_total',
      help: 'Outcome windows closed with complete data.',
      registers: [registry],
    }),
  };
}
