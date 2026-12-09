// 'github-sync' processor (B6, ADR 0016): the stored-state side of GitHub App events — installation lifecycle,
// repositories added or removed, PR close/merge, and the Acknowledge action of `required_high` mode. The webhook never
// touches the database; this job does, idempotently (a redelivered or retried event changes nothing twice).
import type { Job } from 'bullmq';

import { installationIdOf, pullRequestIdOf, repoIdOf } from '@ahal/contracts';
import {
  acknowledgeCheck,
  addRepos,
  closePullRequest,
  disableRepos,
  installationIdFor,
  registerInstallation,
  scheduleDeletion,
  setSuspended,
  windowCandidate,
  withTenant,
  writeAudit,
  type DbClient,
} from '@ahal/db';
import { renderAcknowledged, type GitHubAdapter } from '@ahal/github';
import type { Logger } from '@ahal/observability';
import { JOB_PAYLOADS, type JobPayload } from '@ahal/queues';

import type { Mirrors } from '../github/mirror.js';

export interface GithubSyncDeps {
  db: DbClient;
  github: GitHubAdapter;
  /** Repository mirrors: deleted when a repository leaves the App (no source kept). Optional in unit tests. */
  mirrors?: Pick<Mirrors, 'remove'>;
  /** Enqueue the clone + history backfill of a newly added repository (`deliveryId` keys the job). */
  enqueueBackfill(input: {
    repoId: string;
    installationId: number;
    deliveryId: string;
  }): Promise<void>;
  /**
   * Enqueue the outcome tracking of a merged PR's prediction (B8): opens its 14-day window. Optional (B6 tests);
   * the daily outcome sweep also opens windows a missed enqueue left unopened.
   */
  enqueueTrackOutcomes?(input: {
    repoId: string;
    installationId: number;
    predictionId: string;
    /** Keys the job with the prediction (a completed job with the same ID would swallow a re-add). */
    key: string;
  }): Promise<void>;
}

export interface GithubSyncResult {
  status: 'synced';
  kind: string;
  detail?: string;
}

/** Repositories get a placeholder default branch until their first clone records the real one. */
const UNKNOWN_BRANCH = 'HEAD';

async function tenantOf(db: DbClient, githubInstallationId: number): Promise<string> {
  const tenant = await installationIdFor(db, githubInstallationId);
  // Delivered before installation.created was processed (or after uninstall): retry, then give up.
  if (!tenant) throw new Error(`installation ${githubInstallationId} is not registered`);
  return tenant;
}

export const githubSyncProcessor =
  (deps: GithubSyncDeps) =>
  (logger: Logger) =>
  async (job: Job<JobPayload<'github-sync'>>): Promise<GithubSyncResult> => {
    const { event, deliveryId } = JOB_PAYLOADS['github-sync'].parse(job.data);
    const log = logger.child({ queue: 'github-sync', jobId: job.id, kind: event.kind });
    const { db } = deps;

    switch (event.kind) {
      case 'installation': {
        if (event.action === 'created') {
          const id = installationIdOf(event.installationId);
          await registerInstallation(db, {
            id,
            githubInstallationId: event.installationId,
            accountLogin: event.accountLogin,
            ...(event.accountType ? { accountType: event.accountType } : {}),
          });
          const repos = event.repos.map((r) => ({
            id: repoIdOf(r.githubRepoId),
            githubRepoId: r.githubRepoId,
            fullName: r.fullName,
            defaultBranch: UNKNOWN_BRANCH,
            ...(r.private === undefined ? {} : { private: r.private }),
          }));
          await withTenant(db, id, (tx) => addRepos(tx, repos));
          for (const r of repos)
            await deps.enqueueBackfill({
              repoId: r.id,
              installationId: event.installationId,
              deliveryId,
            });
          log.info({ installation: id, repos: repos.length }, 'installation registered');
          return { status: 'synced', kind: event.kind, detail: `created, ${repos.length} repos` };
        }
        if (event.action === 'deleted') {
          // Source mirrors go first (stored rows wait for the 30-day deletion job, B9); a deleted installation no
          // longer resolves to its tenant, so this runs before it is marked.
          const tenant = await installationIdFor(db, event.installationId);
          if (tenant && deps.mirrors) {
            const { rows } = await withTenant(db, tenant, (tx) =>
              tx.query<{ id: string }>('SELECT id FROM repos'),
            );
            for (const r of rows) await deps.mirrors.remove(r.id);
          }
          await scheduleDeletion(db, event.installationId);
        } else await setSuspended(db, event.installationId, event.action === 'suspend');
        log.info({ action: event.action }, 'installation updated');
        return { status: 'synced', kind: event.kind, detail: event.action };
      }

      case 'installation_repositories': {
        const tenant = await tenantOf(db, event.installationId);
        const added = event.added.map((r) => ({
          id: repoIdOf(r.githubRepoId),
          githubRepoId: r.githubRepoId,
          fullName: r.fullName,
          defaultBranch: UNKNOWN_BRANCH,
          ...(r.private === undefined ? {} : { private: r.private }),
        }));
        const removed = event.removed.map((r) => repoIdOf(r.githubRepoId));
        await withTenant(db, tenant, async (tx) => {
          await addRepos(tx, added);
          await disableRepos(tx, removed);
        });
        for (const id of removed) await deps.mirrors?.remove(id);
        for (const r of added)
          await deps.enqueueBackfill({
            repoId: r.id,
            installationId: event.installationId,
            deliveryId,
          });
        log.info({ added: added.length, removed: event.removed.length }, 'repositories updated');
        return {
          status: 'synced',
          kind: event.kind,
          detail: `+${added.length} -${event.removed.length}`,
        };
      }

      case 'pr_closed': {
        const tenant = await tenantOf(db, event.installationId);
        const repoId = repoIdOf(event.repo.githubRepoId);
        const prId = pullRequestIdOf(event.repo.githubRepoId, event.prNumber);
        const candidate = await withTenant(db, tenant, async (tx) => {
          await closePullRequest(tx, {
            id: prId,
            repoId,
            number: event.prNumber,
            headSha: event.headSha,
            merged: event.merged,
            mergedAt: event.mergedAt,
            mergeCommitSha: event.mergeCommitSha ?? null,
            updatedAt: event.updatedAt,
            ...(event.meta ? { meta: event.meta } : {}),
          });
          // The stored state decides (an older redelivery does not reopen a window for a reopened PR).
          return event.merged ? windowCandidate(tx, prId) : null;
        });
        if (candidate && 'predictionId' in candidate && deps.enqueueTrackOutcomes)
          await deps.enqueueTrackOutcomes({
            repoId,
            installationId: event.installationId,
            predictionId: candidate.predictionId,
            key: deliveryId,
          });
        else if (candidate && 'skip' in candidate)
          log.info({ prId, skip: candidate.skip }, 'merged PR has no outcome window');
        return { status: 'synced', kind: event.kind, detail: event.merged ? 'merged' : 'closed' };
      }

      case 'acknowledge': {
        const tenant = await tenantOf(db, event.installationId);
        const [owner = '', repo = ''] = event.repo.fullName.split('/');
        const ref = {
          installationId: event.installationId,
          owner,
          repo,
          checkRunId: event.checkRunId,
        };
        // Only an action_required check this installation's analyses created, and only once. GitHub shows the
        // button only to people with write access to the repository.
        const result = await withTenant(db, tenant, (tx) =>
          acknowledgeCheck(tx, event.checkRunId, `github:${event.actor}`),
        );
        if (result !== 'acknowledged') {
          log.warn({ checkRunId: event.checkRunId, result }, 'acknowledge ignored');
          return { status: 'synced', kind: event.kind, detail: result };
        }
        const summary = await deps.github.checkRunSummary(ref);
        await deps.github.completeCheckRun(ref, renderAcknowledged(summary, event.actor));
        await writeAudit(db, {
          actor: `github:${event.actor}`,
          action: 'check.acknowledge',
          target: `${repoIdOf(event.repo.githubRepoId)}/check/${event.checkRunId}`,
        });
        log.info({ checkRunId: event.checkRunId }, 'High-risk check acknowledged');
        return { status: 'synced', kind: event.kind, detail: 'acknowledged' };
      }
    }
  };
