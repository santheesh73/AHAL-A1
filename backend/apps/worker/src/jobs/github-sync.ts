// 'github-sync' processor (B6, ADR 0016): the stored-state side of GitHub App events — installation lifecycle,
// repositories added or removed, PR close/merge, and the Acknowledge action of `required_high` mode. The webhook never
// touches the database; this job does, idempotently (a redelivered or retried event changes nothing twice).
import type { Job } from 'bullmq';

import { installationIdOf, pullRequestIdOf, repoIdOf } from '@ahal/contracts';
import {
  addRepos,
  closePullRequest,
  disableRepos,
  installationIdFor,
  registerInstallation,
  scheduleDeletion,
  setSuspended,
  withTenant,
  writeAudit,
  type DbClient,
} from '@ahal/db';
import { renderAcknowledged, type GitHubAdapter } from '@ahal/github';
import type { Logger } from '@ahal/observability';
import { JOB_PAYLOADS, type JobPayload } from '@ahal/queues';

export interface GithubSyncDeps {
  db: DbClient;
  github: GitHubAdapter;
  /** Enqueue the clone + history backfill of a newly added repository (`deliveryId` keys the job). */
  enqueueBackfill(input: {
    repoId: string;
    installationId: number;
    deliveryId: string;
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
          });
          const repos = event.repos.map((r) => ({
            id: repoIdOf(r.githubRepoId),
            githubRepoId: r.githubRepoId,
            fullName: r.fullName,
            defaultBranch: UNKNOWN_BRANCH,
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
        if (event.action === 'deleted') await scheduleDeletion(db, event.installationId);
        else await setSuspended(db, event.installationId, event.action === 'suspend');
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
        }));
        await withTenant(db, tenant, async (tx) => {
          await addRepos(tx, added);
          await disableRepos(
            tx,
            event.removed.map((r) => repoIdOf(r.githubRepoId)),
          );
        });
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
        await withTenant(db, tenant, (tx) =>
          closePullRequest(tx, {
            id: pullRequestIdOf(event.repo.githubRepoId, event.prNumber),
            repoId,
            number: event.prNumber,
            headSha: event.headSha,
            merged: event.merged,
            mergedAt: event.mergedAt,
          }),
        );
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
        // Only a check this installation's analyses created can be acknowledged.
        const known = await withTenant(db, tenant, async (tx) => {
          const { rows } = await tx.query('SELECT 1 FROM analyses WHERE check_run_id = $1', [
            event.checkRunId,
          ]);
          return rows.length > 0;
        });
        if (!known) {
          log.warn(
            { checkRunId: event.checkRunId },
            'acknowledge for an unknown check run ignored',
          );
          return { status: 'synced', kind: event.kind, detail: 'unknown check run' };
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
