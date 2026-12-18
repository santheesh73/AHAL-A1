// @ahal/queues — queue names, typed job payloads and BullMQ factories shared by api and worker.
import {
  Queue,
  UnrecoverableError,
  Worker,
  type Job,
  type JobsOptions,
  type Processor,
  type WorkerOptions,
} from 'bullmq';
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
  /** From installation payloads (B7: `Repo.private`); absent where the event does not carry it. */
  private: z.boolean().optional(),
});

/** A pull request's display fields for the dashboard (B7, E08); absent fields keep their stored values. */
export const PrMetaSchema = z.object({
  title: z.string(),
  url: z.string(),
  authorLogin: z.string().min(1),
  /** Absent when the event carries none; the dashboard then shows GitHub's avatar redirect for the login. */
  authorAvatarUrl: z.string().optional(),
  baseRef: z.string().min(1),
});
export type PrMeta = z.infer<typeof PrMetaSchema>;

/** GitHub events that change stored state (B6 `github-sync`): DB work happens in the worker, never in the webhook. */
export const GithubSyncSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('installation'),
    action: z.enum(['created', 'deleted', 'suspend', 'unsuspend']),
    installationId: GithubId,
    accountLogin: z.string().min(1),
    /** `installation.account.type`, lower-cased (B7: `Installation.accountType`). */
    accountType: z.enum(['organization', 'user']).optional(),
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
    /** `pull_request.merge_commit_sha` of a merged PR (B8): the commit the merge put on the base branch. */
    mergeCommitSha: Sha.nullable().optional(),
    /** `pull_request.updated_at`: stored PR state only moves forward in GitHub's time. */
    updatedAt: z.string().min(1),
    meta: PrMetaSchema.optional(),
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
    /** `pull_request.updated_at` of the event (absent for a check re-run, which carries no PR timestamp). */
    prUpdatedAt: z.string().min(1).optional(),
    /** The PR's display fields (absent for a check re-run). */
    prMeta: PrMetaSchema.optional(),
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

/** Redis key holding the newest head of a PR (`{ sha, updatedAt, ts, ambiguous }`); a running job aborts when it moves on (FR-02). */
export const latestHeadKey = (repoId: string, prNumber: number): string =>
  `ahal:latest:${repoId}:${prNumber}`;

/** The latest "head" of a closed PR: no job's head matches it, so nothing more is posted until it is reopened. */
export const CLOSED_HEAD = 'closed';

export interface LatestHead {
  /** A head SHA, or `CLOSED_HEAD`. */
  sha: string;
  /** `pull_request.updated_at` of the delivery that set it (ISO 8601). */
  updatedAt: string;
  /**
   * Two different heads arrived with the same `updated_at` (GitHub's timestamps have one-second precision), so the
   * order of the deliveries cannot say which is newer. A job then asks GitHub for the PR's current head.
   */
  ambiguous?: boolean;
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
      ? { sha: v.sha, updatedAt: v.updatedAt, ...(v.ambiguous === true ? { ambiguous: true } : {}) }
      : null;
  } catch {
    return null;
  }
}

// Compare-and-set on the delivery's `updated_at` as epoch milliseconds (ARGV[2]), so formats and precisions cannot
// mis-order it. Returns:
//   nil           an older delivery: dropped;
//   '='           the stored head already (a newer timestamp refreshes it and clears an ambiguity);
//   '~' .. prev   the same timestamp as a different stored head: stored, marked ambiguous;
//   prev or ''    advanced, replacing `prev` (or nothing).
const ADVANCE_LATEST = `
local ts = tonumber(ARGV[2])
local function put(amb)
  redis.call('SET', KEYS[1], cjson.encode({ sha = ARGV[1], updatedAt = ARGV[4], ts = ts, ambiguous = amb }), 'EX', ARGV[3])
end
local cur = redis.call('GET', KEYS[1])
if cur then
  local ok, v = pcall(cjson.decode, cur)
  if ok and type(v) == 'table' then
    local vts = tonumber(v.ts)
    if vts and vts > ts then return nil end
    if v.sha == ARGV[1] then
      if vts == nil or vts < ts then put(false) end
      return '='
    end
    if vts and vts == ts then
      put(true)
      return '~' .. tostring(v.sha or '')
    end
    put(false)
    return tostring(v.sha or '')
  end
end
put(false)
return ''
`;

/** Latest-head keys live 30 days after the last push. */
const LATEST_TTL_S = 30 * 24 * 3600;

export type AdvanceResult =
  | { advanced: false; reason: 'stale' | 'current' }
  /** `tie`: same `updated_at` as `previous`, a different head; neither delivery can be called newer. */
  | { advanced: true; previous: string | null; tie: boolean };

/**
 * Records `head` as the PR's newest head unless a newer delivery already did. Returns `{ advanced: false }` with
 * `stale` (an older delivery: drop it) or `current` (this head is already the newest: enqueueing again is safe, the
 * job ID dedupes), else the head it replaced (null if none). Timestamps are compared as epoch milliseconds.
 */
export async function advanceLatestHead(
  redis: Redis,
  repoId: string,
  prNumber: number,
  head: Pick<LatestHead, 'sha' | 'updatedAt'>,
): Promise<AdvanceResult> {
  const ts = Date.parse(head.updatedAt);
  if (!Number.isFinite(ts)) throw new Error(`updated_at is not a timestamp: ${head.updatedAt}`);
  const r = (await redis.eval(
    ADVANCE_LATEST,
    1,
    latestHeadKey(repoId, prNumber),
    head.sha,
    ts,
    LATEST_TTL_S,
    head.updatedAt,
  )) as string | null;
  if (r === null) return { advanced: false, reason: 'stale' };
  if (r === '=') return { advanced: false, reason: 'current' };
  const tie = r.startsWith('~');
  const previous = tie ? r.slice(1) : r;
  return { advanced: true, previous: previous === '' ? null : previous, tie };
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

/**
 * Dead letters (B9). A job lands here when it fails for the last time (attempts exhausted or an UnrecoverableError),
 * or when its processor gave up on its own (`{ status: 'failed' }`, e.g. analyze-pr after completing its check
 * `neutral`). Nothing processes this queue: entries wait for an operator (`ahal dlq list|retry|drop`, runbook
 * `docs/runbooks/dead-letters.md`). Payloads never carry source; PR display fields (`prMeta`, `meta`) are stripped,
 * and an installation's dead letters are dropped when it is purged (`dropDeadLettersFor`). Installation events keep
 * the account login and repository names a retry needs.
 */
export const DEAD_LETTER_QUEUE = 'ahal-dead-letter';

/** Longest error text kept on a dead letter. */
export const DEAD_LETTER_ERROR_MAX = 500;

export const DeadLetterSchema = z.object({
  queue: z.enum(QUEUE_NAMES),
  jobId: z.string(),
  data: z.unknown(),
  reason: z.enum(['exhausted', 'unrecoverable', 'failed_result']),
  error: z.string().max(DEAD_LETTER_ERROR_MAX),
  attemptsMade: z.number().int().nonnegative(),
  /** ISO 8601. */
  failedAt: z.string(),
});
export type DeadLetter = z.infer<typeof DeadLetterSchema>;

export const createDeadLetterQueue = (connection: Redis): Queue<DeadLetter> =>
  new Queue<DeadLetter>(DEAD_LETTER_QUEUE, {
    connection,
    // Kept until an operator retries or drops them; nothing ever completes them.
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: false },
  });

/** A dead letter's own ID: one per source job and attempt count (a re-delivered `failed` event adds nothing). */
export const deadLetterId = (queue: QueueName, jobId: string, attemptsMade: number): string =>
  `${queue}.${jobId}.${attemptsMade}`;

/** Why a failed job is final, or null when BullMQ will retry it. */
export function finalFailure(
  job: Pick<Job, 'attemptsMade' | 'opts'>,
  err: Error,
): DeadLetter['reason'] | null {
  if (err instanceof UnrecoverableError || err.name === 'UnrecoverableError')
    return 'unrecoverable';
  return job.attemptsMade >= (job.opts.attempts ?? 1) ? 'exhausted' : null;
}

/** A payload without PR display fields (title, author, URL): optional in every schema, so a retry still parses. */
export function stripDisplayFields(data: unknown): unknown {
  if (!data || typeof data !== 'object') return data;
  const { prMeta: _prMeta, ...rest } = data as Record<string, unknown>;
  const event = rest.event;
  if (event && typeof event === 'object') {
    const { meta: _meta, ...e } = event as Record<string, unknown>;
    return { ...rest, event: e };
  }
  return rest;
}

export async function addDeadLetter(queue: Queue<DeadLetter>, entry: DeadLetter): Promise<void> {
  const value = DeadLetterSchema.parse({
    ...entry,
    data: stripDisplayFields(entry.data),
    error: entry.error.slice(0, DEAD_LETTER_ERROR_MAX),
  });
  await queue.add('dead-letter', value, {
    jobId: deadLetterId(entry.queue, entry.jobId, entry.attemptsMade),
  });
}

/** The GitHub installation a dead letter's payload belongs to (`installationId` or `event.installationId`). */
export function deadLetterInstallation(entry: Pick<DeadLetter, 'data'>): number | null {
  const d = entry.data as { installationId?: unknown; event?: { installationId?: unknown } } | null;
  const id = d?.installationId ?? d?.event?.installationId;
  return typeof id === 'number' ? id : null;
}

/** Drops every dead letter of one GitHub installation (its data is being purged). Returns how many. */
export async function dropDeadLettersFor(
  queue: Queue<DeadLetter>,
  githubInstallationId: number,
): Promise<number> {
  const ids: string[] = [];
  for (let start = 0; ; start += 500) {
    const jobs = await queue.getJobs(['waiting', 'delayed', 'failed'], start, start + 499, true);
    for (const job of jobs)
      if (job.id && deadLetterInstallation(job.data) === githubInstallationId) ids.push(job.id);
    if (jobs.length < 500) break;
  }
  for (const id of ids) await queue.remove(id);
  return ids.length;
}

export { UnrecoverableError };
export type { Job, Queue, Worker } from 'bullmq';
export type { Redis } from 'ioredis';
