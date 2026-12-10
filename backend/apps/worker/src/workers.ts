import type { JobResult, Logger, WorkerMetrics } from '@ahal/observability';
import { createWorker, QUEUE_NAMES, type QueueName, type Redis, type Worker } from '@ahal/queues';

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
  const workers = names.map((name) => {
    const processor = processors[name](logger) as Parameters<typeof createWorker>[1];
    const worker = createWorker(name, processor, { connection, concurrency });
    worker.on('completed', (_job, result) =>
      options.metrics?.jobs.inc({ queue: name, result: resultOf(result) }),
    );
    worker.on('failed', (job, err) => {
      const final = !job || job.attemptsMade >= (job.opts.attempts ?? 1);
      options.metrics?.jobs.inc({ queue: name, result: final ? 'failed' : 'retried' });
      logger.error({ queue: name, jobId: job?.id, err: err.message, final }, 'job failed');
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
      await connection.quit();
    },
  };
}
