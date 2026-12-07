// History processors (B3): 'mine-history' (incremental, up to `untilSha`) and the history part of 'backfill-repo'
// (full). The checkout comes from an injected provider: the GitHub App clone flow is B6, so until a provider is
// configured the worker keeps the stub processors for these queues.
import type { Job } from 'bullmq';

import { installationIdFor, type BackfillStateUpdate, type DbClient } from '@ahal/db';
import { runMineJob, type IssueSource, type MineJobInput } from '@ahal/history';
import type { Logger } from '@ahal/observability';
import { JOB_PAYLOADS, type JobPayload } from '@ahal/queues';

export interface RepoCheckout {
  /** A local clone with the default branch's full history; `head` is its current default-branch head. */
  checkout(input: { installationId: number; repoId: string }): Promise<{
    path: string;
    head: string;
    release(): Promise<void>;
  }>;
}

export interface HistoryDeps {
  db: DbClient;
  checkout: RepoCheckout;
  /** GitHub facts for fix tiers; omitted → offline (message tiers only). */
  issues?: (input: { installationId: number; repoId: string }) => IssueSource | undefined;
  /** Tenant of a GitHub installation (default: the public installations table). */
  tenantOf?: (githubInstallationId: number) => Promise<string | null>;
  mine?: typeof runMineJob;
  /** Filter, hotfix and co-change settings (defaults: ADR 0012). */
  config?: Pick<MineJobInput, 'filters' | 'hotfix' | 'cochange'>;
  /**
   * Records the backfill state the dashboard shows (B7, `Repo.backfill`) for 'backfill-repo' jobs; omitted → not
   * recorded. A failed attempt that will be retried stays `running`; the last one records `failed`.
   */
  backfillState?: (tenant: string, repoId: string, state: BackfillStateUpdate) => Promise<void>;
}

/** Progress after the clone or fetch (the rest is mining). */
const CHECKED_OUT_PROGRESS = 0.3;

export interface HistoryJobResult {
  status: 'mined';
  mode: 'full' | 'incremental';
  rewritten: boolean;
  /** An out-of-order job older than the stored head: nothing changed. */
  stale: boolean;
  commits: number;
  links: number;
  pairs: number;
  totalMs: number;
}

const processor =
  <N extends 'mine-history' | 'backfill-repo'>(queue: N) =>
  (deps: HistoryDeps) =>
  (logger: Logger) =>
  async (job: Job<JobPayload<N>>): Promise<HistoryJobResult> => {
    const data = JOB_PAYLOADS[queue].parse(job.data) as JobPayload<'backfill-repo'> & {
      untilSha?: string;
    };
    const tenant = await (deps.tenantOf ?? ((id: number) => installationIdFor(deps.db, id)))(
      data.installationId,
    );
    if (!tenant) throw new Error(`unknown installation ${data.installationId}`);
    const record =
      queue === 'backfill-repo' && deps.backfillState
        ? (state: BackfillStateUpdate) => deps.backfillState!(tenant, data.repoId, state)
        : null;
    if (record && job.attemptsMade === 0) await record({ status: 'running', at: new Date() });
    let checkout: Awaited<ReturnType<RepoCheckout['checkout']>>;
    try {
      checkout = await deps.checkout.checkout(data);
    } catch (e) {
      await recordFailure(record, job, 'checkout');
      throw e;
    }
    try {
      await record?.({ status: 'progress', progress: CHECKED_OUT_PROGRESS });
      const out = await (deps.mine ?? runMineJob)({
        db: deps.db,
        installationId: tenant,
        repoId: data.repoId,
        repoPath: checkout.path,
        head: data.untilSha ?? checkout.head,
        mode: queue === 'backfill-repo' ? 'full' : 'incremental',
        issues: deps.issues?.(data),
        ...deps.config,
        // The dashboard state is recorded here (backfill-repo), not per attempt by the miner.
        trackStatus: false,
      });
      const result: HistoryJobResult = {
        status: 'mined',
        mode: out.mode,
        rewritten: out.rewritten,
        stale: out.stale,
        commits: out.result.commits.length,
        links: out.result.links.length,
        pairs: out.pairs,
        totalMs: Math.round(out.result.timings.totalMs),
      };
      if (out.result.stats.issueError)
        logger.warn(
          { queue, jobId: job.id, err: out.result.stats.issueError },
          'GitHub lookups failed; offline tiers used',
        );
      logger.info({ queue, jobId: job.id, repoId: data.repoId, ...result }, `${queue} done`);
      await record?.({ status: 'completed', at: new Date() });
      return result;
    } catch (e) {
      await recordFailure(record, job, 'mine');
      throw e;
    } finally {
      await checkout.release();
    }
  };

/**
 * What every viewer of the repository sees when the backfill fails (`Repo.backfill.error`): a fixed message per
 * stage, never the raw error (database, GitHub or git output). The raw error is in the job's failure and the logs.
 */
export const BACKFILL_ERRORS = {
  checkout: 'Fetching the repository from GitHub failed.',
  mine: 'Mining the repository history failed.',
} as const;

/** On the job's last attempt, the backfill is shown as failed, with a fixed message for the stage that failed. */
async function recordFailure(
  record: ((state: BackfillStateUpdate) => Promise<void>) | null,
  job: Job,
  stage: keyof typeof BACKFILL_ERRORS,
): Promise<void> {
  if (!record || job.attemptsMade + 1 < (job.opts.attempts ?? 1)) return;
  await record({ status: 'failed', at: new Date(), error: BACKFILL_ERRORS[stage] }).catch(
    () => undefined,
  );
}

export const mineHistoryProcessor = processor('mine-history');
export const backfillHistoryProcessor = processor('backfill-repo');
