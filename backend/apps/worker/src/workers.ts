import type { Logger } from '@ahal/observability';
import { createWorker, QUEUE_NAMES, type QueueName, type Redis, type Worker } from '@ahal/queues';

import { processAnalyzePr } from './jobs/analyze-pr.js';
import { backfillHistoryProcessor, processBackfillRepo } from './jobs/backfill-repo.js';
import type { HistoryDeps } from './jobs/history.js';
import { processIndexCommit } from './jobs/index-commit.js';
import { processIngestCi } from './jobs/ingest-ci.js';
import { mineHistoryProcessor, processMineHistory } from './jobs/mine-history.js';
import { processTrackOutcomes } from './jobs/track-outcomes.js';

const PROCESSORS = {
  'analyze-pr': processAnalyzePr,
  'backfill-repo': processBackfillRepo,
  'mine-history': processMineHistory,
  'index-commit': processIndexCommit,
  'ingest-ci': processIngestCi,
  'track-outcomes': processTrackOutcomes,
} satisfies Record<QueueName, unknown>;

export interface WorkerPool {
  workers: Worker[];
  /** Closes every worker (waiting for active jobs), then the shared connection. */
  close(): Promise<void>;
}

export async function startWorkers(options: {
  connection: Redis;
  concurrency: number;
  logger: Logger;
  /** History mining (B3) needs a database and a checkout provider; without them those queues stay stubs. */
  history?: HistoryDeps;
}): Promise<WorkerPool> {
  const { connection, concurrency, logger, history } = options;
  const processors = {
    ...PROCESSORS,
    ...(history
      ? {
          'mine-history': mineHistoryProcessor(history),
          'backfill-repo': backfillHistoryProcessor(history),
        }
      : {}),
  };
  const workers = QUEUE_NAMES.map((name) => {
    const processor = processors[name](logger) as Parameters<typeof createWorker>[1];
    const worker = createWorker(name, processor, { connection, concurrency });
    worker.on('failed', (job, err) =>
      logger.error({ queue: name, jobId: job?.id, err: err.message }, 'job failed'),
    );
    worker.on('error', (err) => logger.error({ queue: name, err: err.message }, 'worker error'));
    return worker;
  });
  await Promise.all(workers.map((w) => w.waitUntilReady()));
  logger.info({ queues: [...QUEUE_NAMES], concurrency }, 'worker ready');
  return {
    workers,
    close: async () => {
      await Promise.all(workers.map((w) => w.close()));
      await connection.quit();
    },
  };
}
