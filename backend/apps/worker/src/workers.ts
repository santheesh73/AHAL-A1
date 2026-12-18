import { installationDeleted } from '@ahal/db';
import type { JobResult, Logger, WorkerMetrics } from '@ahal/observability';
import {
  addDeadLetter,
  createDeadLetterQueue,
  createWorker,
  finalFailure,
  QUEUE_NAMES,
  type DeadLetter,
  type Job,
  type QueueName,
  type Redis,
  type Worker,
} from '@ahal/queues';

import { analyzePrProcessor, processAnalyzePr, type AnalyzePrDeps } from './jobs/analyze-pr.js';
import { backfillHistoryProcessor, processBackfillRepo } from './jobs/backfill-repo.js';
import { githubSyncProcessor, type GithubSyncDeps } from './jobs/github-sync.js';
import type { HistoryDeps } from './jobs/history.js';
import { processIndexCommit } from './jobs/index-commit.js';
import { ingestCiProcessor, processIngestCi, type IngestCiDeps } from './jobs/ingest-ci.js';
import { mineHistoryProcessor, processMineHistory } from './jobs/mine-history.js';
import { stubProcessor } from './jobs/stub.js';
import {
  processTrackOutcomes,
  trackOutcomesProcessor,
  type TrackOutcomesDeps,
} from './jobs/track-outcomes.js';

const PROCESSORS = {
  'analyze-pr': processAnalyzePr,
  'backfill-repo': processBackfillRepo,
  'mine-history': processMineHistory,
  'index-commit': processIndexCommit,
  'ingest-ci': processIngestCi,
  'track-outcomes': processTrackOutcomes,
  'github-sync': stubProcessor('github-sync'),
} satisfies Record<QueueName, unknown>;

/** A processor's own outcome (`{ status: 'superseded' | 'skipped' | 'failed' }`) counts as that result. */
function resultOf(value: unknown): JobResult {
  const status =
    typeof value === 'object' && value !== null
      ? (value as { status?: unknown }).status
      : undefined;
  return status === 'superseded' || status === 'skipped' || status === 'failed'
    ? status
    : 'completed';
}

/**
 * The GitHub installation a job belongs to, unless it is an installation event (a reinstall must reach a deleted
 * installation). `installationId` or `event.installationId` in the payload.
 */
export function jobInstallation(data: unknown): number | null {
  const d = data as { installationId?: unknown; event?: { kind?: unknown; installationId?: unknown } } | null;
  if (d?.event?.kind === 'installation') return null;
  const id = d?.installationId ?? d?.event?.installationId;
  return typeof id === 'number' ? id : null;
}

/**
 * Skips jobs of uninstalled or deleted installations (B9 review): without it they retry, dead-letter and page, for
 * example after `ahal data delete --even-if-installed` while the App is still installed on GitHub.
 */
export function skipDeletedInstallations<P extends (job: Job) => Promise<unknown>>(
  processor: P,
  isDeleted: (githubInstallationId: number) => Promise<boolean>,
): (job: Job) => Promise<unknown> {
  return async (job) => {
    const id = jobInstallation(job.data);
    if (id !== null && (await isDeleted(id)))
      return { status: 'skipped', reason: 'installation deleted' };
    return processor(job);
  };
}

const errorOf = (value: unknown): string => {
  const e =
    typeof value === 'object' && value !== null ? (value as { error?: unknown }).error : undefined;
  return typeof e === 'string' ? e : 'failed';
};

export interface WorkerPool {
  workers: Worker[];
  /** Closes every worker (waiting for active jobs), then the shared connection. */
  close(): Promise<void>;
}

/** The GitHub App pipeline (B6): analyze-pr and github-sync. */
export interface AppDeps {
  analyzePr: AnalyzePrDeps;
  githubSync: GithubSyncDeps;
  ingestCi: IngestCiDeps;
  trackOutcomes: TrackOutcomesDeps;
}

export async function startWorkers(options: {
  connection: Redis;
  concurrency: number;
  logger: Logger;
  /** History mining (B3) needs a database and a checkout provider; without them those queues stay stubs. */
  history?: HistoryDeps;
  /** Without the GitHub App configuration, analyze-pr and github-sync stay stubs. */
  app?: AppDeps;
  /** Queues to run (default: all). */
  queues?: readonly QueueName[];
  /** Job results per queue (`ahal_jobs_total`, B9). */
  metrics?: WorkerMetrics;
}): Promise<WorkerPool> {
  const { connection, concurrency, logger, history, app } = options;
  const processors = {
    ...PROCESSORS,
    ...(history
      ? {
          'mine-history': mineHistoryProcessor(history),
          'backfill-repo': backfillHistoryProcessor(history),
        }
      : {}),
    ...(app
      ? {
          'analyze-pr': analyzePrProcessor(app.analyzePr),
          'github-sync': githubSyncProcessor(app.githubSync),
          'ingest-ci': ingestCiProcessor(app.ingestCi),
          'track-outcomes': trackOutcomesProcessor(app.trackOutcomes),
        }
      : {}),
  };
  const names = options.queues ?? QUEUE_NAMES;
  const deadLetters = createDeadLetterQueue(connection);
  const deadLetter = (entry: DeadLetter) => {
    options.metrics?.jobs.inc({ queue: entry.queue, result: 'dead_lettered' });
    logger.error(
      { alert: 'job_dead_lettered', queue: entry.queue, jobId: entry.jobId, reason: entry.reason },
      'job dead-lettered',
    );
    addDeadLetter(deadLetters, entry).catch((e: unknown) =>
      logger.error(
        { queue: entry.queue, jobId: entry.jobId, err: e instanceof Error ? e.message : String(e) },
        'dead letter not stored',
      ),
    );
  };
  const workers = names.map((name) => {
    const own = processors[name](logger) as Parameters<typeof createWorker>[1];
    const db = app?.analyzePr.db;
    const processor = db
      ? skipDeletedInstallations(own, (id) => installationDeleted(db, id))
      : own;
    const worker = createWorker(name, processor, { connection, concurrency });
    worker.on('completed', (job, result) => {
      const r = resultOf(result);
      options.metrics?.jobs.inc({ queue: name, result: r });
      // The processor gave up on its own (analyze-pr: check completed neutral, analysis `failed`).
      if (r === 'failed')
        deadLetter({
          queue: name,
          jobId: job.id ?? '',
          data: job.data,
          reason: 'failed_result',
          error: errorOf(result),
          attemptsMade: job.attemptsMade,
          failedAt: new Date().toISOString(),
        });
    });
    worker.on('failed', (job, err) => {
      const reason = job ? finalFailure(job, err) : 'exhausted';
      options.metrics?.jobs.inc({ queue: name, result: reason ? 'failed' : 'retried' });
      logger.error(
        { queue: name, jobId: job?.id, err: err.message, final: Boolean(reason) },
        'job failed',
      );
      if (job && reason)
        deadLetter({
          queue: name,
          jobId: job.id ?? '',
          data: job.data,
          reason,
          error: err.message,
          attemptsMade: job.attemptsMade,
          failedAt: new Date().toISOString(),
        });
    });
    worker.on('error', (err) => logger.error({ queue: name, err: err.message }, 'worker error'));
    return worker;
  });
  await Promise.all(workers.map((w) => w.waitUntilReady()));
  logger.info(
    { queues: [...names], concurrency, githubApp: Boolean(app), history: Boolean(history) },
    'worker ready',
  );
  return {
    workers,
    close: async () => {
      await Promise.all(workers.map((w) => w.close()));
      await deadLetters.close();
      await connection.quit();
    },
  };
}
