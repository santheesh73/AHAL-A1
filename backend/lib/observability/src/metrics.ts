import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';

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
