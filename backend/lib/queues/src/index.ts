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
  'github-sync',
] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

const RepoRef = { repoId: z.string().regex(/^repo_/), installationId: z.number().int().positive() };
const Sha = z.string().regex(/^[0-9a-f]{40}$/);
const GithubId = z.number().int().positive();
const RepoName = z.object({
  githubRepoId: GithubId,
  fullName: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
});

/** GitHub events that change stored state (B6 `github-sync`): DB work happens in the worker, never in the webhook. */
export const GithubSyncSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('installation'),
    action: z.enum(['created', 'deleted', 'suspend', 'unsuspend']),
    installationId: GithubId,
    accountLogin: z.string().min(1),
    repos: z.array(RepoName),
  }),
  z.object({
    kind: z.literal('installation_repositories'),
    installationId: GithubId,
    added: z.array(RepoName),
    removed: z.array(RepoName),
  }),
  z.object({
    kind: z.literal('pr_closed'),
    installationId: GithubId,
    repo: RepoName,
    prNumber: z.number().int().min(1),
    headSha: Sha,
    merged: z.boolean(),
    mergedAt: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('acknowledge'),
    installationId: GithubId,
    repo: RepoName,
    checkRunId: GithubId,
    headSha: Sha,
    actor: z.string().min(1),
  }),
]);
export type GithubSync = z.infer<typeof GithubSyncSchema>;

/**
 * Job payload schemas. Minimal placeholders: each milestone extends its own payload.
 * Job IDs: analyze-pr uses `analyzePrJobId` (one job per head SHA); a newer push removes the older waiting job (B6).
 */
export const JOB_PAYLOADS = {
  /** B6 — GitHub App: analyse a PR head. */
  'analyze-pr': z.object({
    ...RepoRef,
    prNumber: z.number().int().min(1),
    headSha: Sha,
    deliveryId: z.string().optional(),
    /** The PR's base branch head when the event was sent; the diff base is its merge base with the head. */
    baseSha: Sha,
    repo: RepoName,
    /** When the webhook arrived (epoch ms): webhook-to-check latency is measured from here. */
    receivedAt: z.number().int().nonnegative(),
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
  /** B6 — installation lifecycle, PR close, check acknowledgement. */
  'github-sync': z.object({ deliveryId: z.string(), event: GithubSyncSchema }),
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
  'github-sync': 'B6',
};

/**
 * One analyze-pr job per PR head. BullMQ forbids `:` in custom job IDs, so the kickoff's
 * `<repoId>:<prNumber>:<headSha>` is written with dots.
 */
export const analyzePrJobId = (repoId: string, prNumber: number, headSha: string): string =>
  `${repoId}.${prNumber}.${headSha}`;

/** Redis key holding the newest head of a PR (`{ sha, updatedAt }`); a running job aborts when it moves on (FR-02). */
export const latestHeadKey = (repoId: string, prNumber: number): string =>
  `ahal:latest:${repoId}:${prNumber}`;

export interface LatestHead {
  sha: string;
  /** `pull_request.updated_at` of the delivery that set it (ISO 8601). */
  updatedAt: string;
}

/** The newest head recorded for a PR, or null. */
export async function readLatestHead(
  redis: Redis,
  repoId: string,
  prNumber: number,
): Promise<LatestHead | null> {
  const raw = await redis.get(latestHeadKey(repoId, prNumber));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<LatestHead>;
    return typeof v.sha === 'string' && typeof v.updatedAt === 'string'
      ? { sha: v.sha, updatedAt: v.updatedAt }
      : null;
  } catch {
    return null;
  }
}

// Compare-and-set: advance only when the new delivery is not older than the stored one, so an out-of-order
// delivery can never roll the PR back. Returns the previous head SHA (or "") when it advanced, "=" when the head is
// already the stored one, nil when the delivery is older.
const ADVANCE_LATEST = `
local cur = redis.call('GET', KEYS[1])
if cur then
  local ok, v = pcall(cjson.decode, cur)
  if ok and type(v) == 'table' and v.updatedAt and v.updatedAt > ARGV[2] then return nil end
  if ok and type(v) == 'table' and v.sha == ARGV[1] then return '=' end
  redis.call('SET', KEYS[1], cjson.encode({ sha = ARGV[1], updatedAt = ARGV[2] }), 'EX', ARGV[3])
  if ok and type(v) == 'table' and v.sha then return v.sha end
  return ''
end
redis.call('SET', KEYS[1], cjson.encode({ sha = ARGV[1], updatedAt = ARGV[2] }), 'EX', ARGV[3])
return ''
`;

/** Latest-head keys live 30 days after the last push. */
const LATEST_TTL_S = 30 * 24 * 3600;

export type AdvanceResult =
  { advanced: false; reason: 'stale' | 'current' } | { advanced: true; previous: string | null };

/**
 * Records `head` as the PR's newest head unless a newer delivery already did. Returns `{ advanced: false }` with
 * `stale` (an older delivery: drop it) or `current` (this head is already the newest: enqueueing again is safe, the
 * job ID dedupes), else the head it replaced (null if none).
 * `updatedAt` must be ISO 8601 UTC with the same precision for every delivery (GitHub sends `…Z` seconds), so the
 * string comparison is chronological.
 */
export async function advanceLatestHead(
  redis: Redis,
  repoId: string,
  prNumber: number,
  head: LatestHead,
): Promise<AdvanceResult> {
  const r = (await redis.eval(
    ADVANCE_LATEST,
    1,
    latestHeadKey(repoId, prNumber),
    head.sha,
    head.updatedAt,
    LATEST_TTL_S,
  )) as string | null;
  if (r === null) return { advanced: false, reason: 'stale' };
  if (r === '=') return { advanced: false, reason: 'current' };
  return { advanced: true, previous: r === '' ? null : r };
}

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
