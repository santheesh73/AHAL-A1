// @ahal/queues — queue names, typed job payloads and BullMQ factories shared by api and worker.
import { Queue, Worker, type JobsOptions, type Processor, type WorkerOptions } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';
import { z } from 'zod';

export const QUEUE_NAMES = [
  'analyze-pr',
  'backfill-repo',
  'mine-history',
  'index-commit',
  'ingest-ci',
  'track-outcomes',
] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

const RepoRef = { repoId: z.string().regex(/^repo_/), installationId: z.number().int().positive() };
const Sha = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * Job payload schemas. Minimal placeholders: each milestone extends its own payload.
 * Job IDs: analyze-pr uses `${repoId}:${prNumber}` so a newer push replaces the older job (B6).
 */
export const JOB_PAYLOADS = {
  /** B6 — GitHub App: analyse a PR head. */
  'analyze-pr': z.object({
    ...RepoRef,
    prNumber: z.number().int().min(1),
    headSha: Sha,
    deliveryId: z.string().optional(),
  }),
  /** B6 — installation flow: clone + backfill history for a newly added repo. */
  'backfill-repo': z.object({ ...RepoRef }),
  /** B3 — history miner: incremental co-change / SZZ mining up to a commit. */
  'mine-history': z.object({ ...RepoRef, untilSha: Sha }),
  /** B2 — index a default-branch commit into a graph snapshot. */
  'index-commit': z.object({ ...RepoRef, sha: Sha }),
  /** B8 — ingest a GitHub Actions workflow run. */
  'ingest-ci': z.object({ ...RepoRef, workflowRunId: z.number().int().positive() }),
  /** B8 — 14-day outcome window for a merged PR's prediction. */
  'track-outcomes': z.object({ ...RepoRef, predictionId: z.string().regex(/^pred_/) }),
} satisfies Record<QueueName, z.ZodType>;

export type JobPayload<N extends QueueName> = z.infer<(typeof JOB_PAYLOADS)[N]>;

/** Milestone that implements each queue's processor. */
export const QUEUE_MILESTONES: Record<QueueName, string> = {
  'analyze-pr': 'B6',
  'backfill-repo': 'B6',
  'mine-history': 'B3',
  'index-commit': 'B2',
  'ingest-ci': 'B8',
  'track-outcomes': 'B8',
};

/** Shared retry defaults: 5 attempts with exponential backoff. */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: { count: 1_000 },
  removeOnFail: { count: 5_000 },
};

/** One Redis connection that queues and workers share. BullMQ requires maxRetriesPerRequest: null. */
export function createRedisConnection(url: string, options: RedisOptions = {}): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, ...options });
}

export function createQueue<N extends QueueName>(name: N, connection: Redis): Queue<JobPayload<N>> {
  return new Queue<JobPayload<N>>(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
}

export function createWorker<N extends QueueName, R = unknown>(
  name: N,
  processor: Processor<JobPayload<N>, R>,
  options: { connection: Redis; concurrency: number } & Partial<
    Omit<WorkerOptions, 'connection' | 'concurrency'>
  >,
): Worker<JobPayload<N>, R> {
  return new Worker<JobPayload<N>, R>(name, processor, { autorun: true, ...options });
}

export type { Queue, Worker } from 'bullmq';
export type { Redis } from 'ioredis';
