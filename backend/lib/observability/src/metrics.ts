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
  return { registry, httpRequestDuration };
}

/** The outcome tracker's completeness metrics (B8, ADR 0018). */
export interface OutcomeMetrics {
  /** Outcome windows not closed 24 h after they were due, per the last completeness check. */
  windowsOverdue: Gauge;
  /** Windows closed (complete data, outcomes final). */
  windowsClosed: Counter;
}

/** On the given registry (the worker's, B9), or a registry of their own (tests). */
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

/** Results counted per job (`ahal_jobs_total`). */
export type JobResult =
  'completed' | 'failed' | 'retried' | 'dead_lettered' | 'superseded' | 'skipped';

/** The worker's metrics (B9): served on its ops port, scraped by Prometheus, alerted on in `infra/alerts/`. */
export interface WorkerMetrics extends OutcomeMetrics {
  registry: Registry;
  /** Webhook receipt → check completed (NFR-01: p95 ≤ 90 s). */
  checkLatency: Histogram;
  /** Duration of each analyze-pr stage (fetch, base_index, base_load, head_index, impact, report, publish, total). */
  stageSeconds: Histogram<'stage'>;
  jobs: Counter<'queue' | 'result'>;
  /** Jobs per queue and state, sampled by the worker every 15 s. */
  queueJobs: Gauge<'queue' | 'state'>;
  /** UNRESOLVED edges per analysis. */
  unresolved: Histogram;
  /** Analyses that ran over a per-repo budget. */
  budgetExceeded: Counter<'kind'>;
  /** LLM gate decisions (B9 scaffold; a provider arrives in B10). */
  llmRequests: Counter<'result'>;
  /** Drafted sentences dropped by the LLM guardrails, by reason (a fixed set). */
  llmGuardrail: Counter<'reason'>;
  retentionRowsDeleted: Counter<'table'>;
  installationsPurged: Counter;
  /** Unix time of the last successful lifecycle run per kind (deletion, retention). */
  lifecycleLastSuccess: Gauge<'kind'>;
}

export function createWorkerMetrics(service = 'worker'): WorkerMetrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry, prefix: 'ahal_' });
  const registers = [registry];
  return {
    registry,
    ...createOutcomeMetrics(registry),
    checkLatency: new Histogram({
      name: 'ahal_check_latency_seconds',
      help: 'Webhook received to check run completed (NFR-01).',
      buckets: [5, 10, 20, 30, 45, 60, 90, 120, 180, 300, 600],
      registers,
    }),
    stageSeconds: new Histogram({
      name: 'ahal_analysis_stage_seconds',
      help: 'analyze-pr stage durations.',
      labelNames: ['stage'] as const,
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300],
      registers,
    }),
    jobs: new Counter({
      name: 'ahal_jobs_total',
      help: 'Jobs by queue and result.',
      labelNames: ['queue', 'result'] as const,
      registers,
    }),
    queueJobs: new Gauge({
      name: 'ahal_queue_jobs',
      help: 'Jobs per queue and state (sampled).',
      labelNames: ['queue', 'state'] as const,
      registers,
    }),
    unresolved: new Histogram({
      name: 'ahal_analysis_unresolved_edges',
      help: 'UNRESOLVED edges per analysis.',
      buckets: [0, 1, 5, 20, 50, 100, 500, 2000],
      registers,
    }),
    budgetExceeded: new Counter({
      name: 'ahal_budget_exceeded_total',
      help: 'Analyses over a per-repo budget, by kind (compute, llm).',
      labelNames: ['kind'] as const,
      registers,
    }),
    llmRequests: new Counter({
      name: 'ahal_llm_requests_total',
      help: 'LLM gate decisions by result.',
      labelNames: ['result'] as const,
      registers,
    }),
    llmGuardrail: new Counter({
      name: 'ahal_llm_guardrail_total',
      help: 'Drafted summary sentences dropped by the LLM guardrails, by reason.',
      labelNames: ['reason'] as const,
      registers,
    }),
    retentionRowsDeleted: new Counter({
      name: 'ahal_retention_rows_deleted_total',
      help: 'Rows deleted by the retention job, by table.',
      labelNames: ['table'] as const,
      registers,
    }),
    installationsPurged: new Counter({
      name: 'ahal_installations_purged_total',
      help: 'Installations whose data was deleted.',
      registers,
    }),
    lifecycleLastSuccess: new Gauge({
      name: 'ahal_lifecycle_last_success_timestamp_seconds',
      help: 'Unix time of the last successful lifecycle run, by kind.',
      labelNames: ['kind'] as const,
      registers,
    }),
  };
}
