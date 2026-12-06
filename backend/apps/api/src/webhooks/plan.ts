// S01 routing (B6, ADR 0016): a handled GitHub event → the jobs it enqueues. Pure: no Redis, no DB, no clock (the
// receive time is passed in). Payloads are parsed with loose schemas of the fields AHAL reads (GitHub owns the shape),
// and every job is validated against its queue payload schema before anything is enqueued.
import { z } from 'zod';

import { pullRequestIdOf, repoIdOf } from '@ahal/contracts';
import { ACKNOWLEDGE_ACTION } from '@ahal/github';
import {
  analyzePrJobId,
  CLOSED_HEAD,
  JOB_PAYLOADS,
  type JobPayload,
  type LatestHead,
  type QueueName,
} from '@ahal/queues';

const Id = z.number().int().positive();
const Sha = z.string().regex(/^[0-9a-f]{40}$/);
const ZERO_SHA = '0'.repeat(40);

const Repository = z.looseObject({
  id: Id,
  full_name: z.string().min(3),
  default_branch: z.string().optional(),
});
const Installation = z.looseObject({ id: Id });
const RepoEntry = z.looseObject({ id: Id, full_name: z.string().min(3) });

const PullRequestEvent = z.looseObject({
  action: z.string(),
  installation: Installation,
  repository: Repository,
  pull_request: z.looseObject({
    number: z.number().int().positive(),
    draft: z.boolean().optional(),
    updated_at: z.string().min(1),
    merged: z.boolean().nullish(),
    merged_at: z.string().nullish(),
    head: z.looseObject({ sha: Sha }),
    base: z.looseObject({ sha: Sha }),
  }),
});

const CheckRunEvent = z.looseObject({
  action: z.string(),
  installation: Installation,
  repository: Repository,
  sender: z.looseObject({ login: z.string().min(1) }),
  requested_action: z.looseObject({ identifier: z.string() }).optional(),
  check_run: z.looseObject({
    id: Id,
    head_sha: Sha,
    pull_requests: z
      .array(
        z.looseObject({
          number: z.number().int().positive(),
          base: z.looseObject({ sha: Sha }),
        }),
      )
      .default([]),
  }),
});

const PushEvent = z.looseObject({
  after: z.string(),
  installation: Installation,
  repository: Repository,
});

const WorkflowRunEvent = z.looseObject({
  installation: Installation,
  repository: Repository,
  workflow_run: z.looseObject({ id: Id }),
});

const InstallationEvent = z.looseObject({
  action: z.enum(['created', 'deleted', 'suspend', 'unsuspend']),
  installation: z.looseObject({
    id: Id,
    account: z.looseObject({ login: z.string().min(1) }).nullish(),
  }),
  repositories: z.array(RepoEntry).nullish(),
});

const InstallationReposEvent = z.looseObject({
  installation: Installation,
  repositories_added: z.array(RepoEntry).default([]),
  repositories_removed: z.array(RepoEntry).default([]),
});

/** One job to enqueue. A push's `analyze-pr` and a PR close carry the head that must become the PR's latest first. */
export type PlannedJob = {
  [N in QueueName]: {
    queue: N;
    jobId: string;
    payload: JobPayload<N>;
    /**
     * Advance the PR's latest head (compare-and-set) before enqueueing; an older delivery is dropped. A push sets its
     * head SHA, a close sets `CLOSED_HEAD`.
     */
    latest?: { repoId: string; prNumber: number; head: Pick<LatestHead, 'sha' | 'updatedAt'> };
    /** analyze-pr from a re-run: enqueue only while this head is still the latest (or none is recorded). */
    onlyIfLatest?: { repoId: string; prNumber: number; sha: string };
  };
}[QueueName];

export type WebhookPlan =
  | { kind: 'ignore'; reason: string }
  /** Handled; `jobs` may be empty (an event that is only logged). */
  | { kind: 'enqueue'; jobs: PlannedJob[]; note?: string };

export class WebhookPayloadError extends Error {}

function parse<T extends z.ZodType>(schema: T, payload: unknown, event: string): z.infer<T> {
  const r = schema.safeParse(payload);
  if (!r.success)
    throw new WebhookPayloadError(
      `${event} payload is missing fields AHAL needs: ${r.error.issues
        .slice(0, 3)
        .map((i) => i.path.join('.') || '(root)')
        .join(', ')}`,
    );
  return r.data;
}

function job<N extends QueueName>(queue: N, jobId: string, payload: JobPayload<N>): PlannedJob {
  return { queue, jobId, payload: JOB_PAYLOADS[queue].parse(payload) } as PlannedJob;
}

const repoName = (r: { id: number; full_name: string }) => ({
  githubRepoId: r.id,
  fullName: r.full_name,
});

/**
 * Plans the jobs for a handled event (`isHandledEvent` already returned true). Throws `WebhookPayloadError` for a
 * payload without the fields AHAL reads.
 */
export function planWebhook(
  event: string,
  payload: unknown,
  deliveryId: string,
  receivedAt: number,
): WebhookPlan {
  switch (event) {
    case 'pull_request': {
      const p = parse(PullRequestEvent, payload, event);
      const pr = p.pull_request;
      const repoId = repoIdOf(p.repository.id);
      const repo = repoName(p.repository);
      if (p.action === 'closed') {
        // The latest head becomes CLOSED_HEAD: waiting and running analyses of the PR stop posting. A reopen (newer
        // updated_at) moves it back to the head.
        const close = job('github-sync', `sync.${deliveryId}`, {
          deliveryId,
          event: {
            kind: 'pr_closed',
            installationId: p.installation.id,
            repo,
            prNumber: pr.number,
            headSha: pr.head.sha,
            merged: pr.merged === true,
            mergedAt: pr.merged_at ?? null,
            updatedAt: pr.updated_at,
          },
        });
        return {
          kind: 'enqueue',
          jobs: [
            {
              ...close,
              latest: {
                repoId,
                prNumber: pr.number,
                head: { sha: CLOSED_HEAD, updatedAt: pr.updated_at },
              },
            },
          ],
        };
      }
      if (pr.draft === true) return { kind: 'ignore', reason: 'draft pull request' };
      const analyze = job('analyze-pr', analyzePrJobId(repoId, pr.number, pr.head.sha), {
        repoId,
        installationId: p.installation.id,
        prNumber: pr.number,
        headSha: pr.head.sha,
        baseSha: pr.base.sha,
        repo,
        deliveryId,
        receivedAt,
        prUpdatedAt: pr.updated_at,
      });
      return {
        kind: 'enqueue',
        jobs: [
          {
            ...analyze,
            latest: {
              repoId,
              prNumber: pr.number,
              head: { sha: pr.head.sha, updatedAt: pr.updated_at },
            },
          },
        ],
      };
    }

    case 'check_run': {
      const p = parse(CheckRunEvent, payload, event);
      const repoId = repoIdOf(p.repository.id);
      const repo = repoName(p.repository);
      const run = p.check_run;
      if (p.action === 'requested_action') {
        if (p.requested_action?.identifier !== ACKNOWLEDGE_ACTION)
          return { kind: 'ignore', reason: 'unknown check run action' };
        return {
          kind: 'enqueue',
          jobs: [
            job('github-sync', `sync.${deliveryId}`, {
              deliveryId,
              event: {
                kind: 'acknowledge',
                installationId: p.installation.id,
                repo,
                checkRunId: run.id,
                headSha: run.head_sha,
                actor: p.sender.login,
              },
            }),
          ],
        };
      }
      // rerequested: re-run every PR this check belongs to (none for a fork's PR: nothing to do). The job ID gains the
      // delivery so the same head analyses again; a head that is no longer the PR's latest is skipped.
      if (run.pull_requests.length === 0)
        return { kind: 'ignore', reason: 'check run has no pull request in this repository' };
      return {
        kind: 'enqueue',
        jobs: run.pull_requests.map((pr) => ({
          ...job(
            'analyze-pr',
            `${analyzePrJobId(repoId, pr.number, run.head_sha)}.rerun-${deliveryId}`,
            {
              repoId,
              installationId: p.installation.id,
              prNumber: pr.number,
              headSha: run.head_sha,
              baseSha: pr.base.sha,
              repo,
              deliveryId,
              receivedAt,
            },
          ),
          onlyIfLatest: { repoId, prNumber: pr.number, sha: run.head_sha },
        })),
      };
    }

    case 'push': {
      const p = parse(PushEvent, payload, event);
      if (p.after === ZERO_SHA) return { kind: 'ignore', reason: 'default branch deleted' };
      const repoId = repoIdOf(p.repository.id);
      const ref = { repoId, installationId: p.installation.id };
      const sha = parse(Sha, p.after, 'push.after');
      return {
        kind: 'enqueue',
        jobs: [
          job('index-commit', `index.${repoId}.${sha}`, { ...ref, sha }),
          job('mine-history', `mine.${repoId}.${sha}`, { ...ref, untilSha: sha }),
        ],
      };
    }

    case 'workflow_run': {
      const p = parse(WorkflowRunEvent, payload, event);
      const repoId = repoIdOf(p.repository.id);
      return {
        kind: 'enqueue',
        jobs: [
          job('ingest-ci', `ci.${repoId}.${p.workflow_run.id}`, {
            repoId,
            installationId: p.installation.id,
            workflowRunId: p.workflow_run.id,
          }),
        ],
      };
    }

    case 'installation': {
      const p = parse(InstallationEvent, payload, event);
      return {
        kind: 'enqueue',
        jobs: [
          job('github-sync', `sync.${deliveryId}`, {
            deliveryId,
            event: {
              kind: 'installation',
              action: p.action,
              installationId: p.installation.id,
              accountLogin: p.installation.account?.login ?? String(p.installation.id),
              repos: (p.repositories ?? []).map(repoName),
            },
          }),
        ],
      };
    }

    case 'installation_repositories': {
      const p = parse(InstallationReposEvent, payload, event);
      return {
        kind: 'enqueue',
        jobs: [
          job('github-sync', `sync.${deliveryId}`, {
            deliveryId,
            event: {
              kind: 'installation_repositories',
              installationId: p.installation.id,
              added: p.repositories_added.map(repoName),
              removed: p.repositories_removed.map(repoName),
            },
          }),
        ],
      };
    }

    case 'deployment_status':
      // Stage 2 data collection: no table yet, so the event is logged and acknowledged.
      return { kind: 'enqueue', jobs: [], note: 'deployment_status logged only (Stage 2)' };

    default:
      return { kind: 'ignore', reason: `no route for ${event}` };
  }
}

/** The PR a planned analyze-pr job belongs to (for logs). */
export const prIdOfJob = (j: PlannedJob): string | null =>
  j.queue === 'analyze-pr'
    ? pullRequestIdOf(j.payload.repo.githubRepoId, j.payload.prNumber)
    : null;
