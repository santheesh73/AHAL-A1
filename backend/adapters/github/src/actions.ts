// GitHub reads for the outcome tracker (B8, ADR 0018): a workflow run, the jobs of one of its attempts, its artifacts
// and an artifact's zip (`actions: read`), and a branch's head commit (`contents: read`; docs/github-app.md §1). Only identifiers, names,
// times and conclusions are returned; logs are never fetched.
import type { DownloadLimits, DownloadResult, GitHubAppClient } from './client.js';
import { GitHubApiError } from './issues.js';

export interface ActionsRepoRef {
  installationId: number;
  owner: string;
  repo: string;
}

export interface WorkflowRunFacts {
  id: number;
  name: string;
  headSha: string;
  headBranch: string | null;
  event: string;
  attempt: number;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  /** `updated_at` of a completed run (GitHub reports no completion time of its own). */
  completedAt: string | null;
  /** PRs of this repository whose head the run is for. */
  prNumbers: number[];
}

export interface WorkflowJobFacts {
  id: number;
  name: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface ArtifactFacts {
  id: number;
  name: string;
  sizeInBytes: number;
  expired: boolean;
}

export interface ActionsSource {
  /** The run, or null when GitHub no longer has it (404). */
  workflowRun(r: ActionsRepoRef, runId: number): Promise<WorkflowRunFacts | null>;
  runJobs(r: ActionsRepoRef, runId: number, attempt: number): Promise<WorkflowJobFacts[]>;
  runArtifacts(r: ActionsRepoRef, runId: number): Promise<ArtifactFacts[]>;
  downloadArtifact(
    r: ActionsRepoRef,
    artifactId: number,
    limits: DownloadLimits,
  ): Promise<DownloadResult>;
  /** The branch's head commit SHA, or null when the branch does not exist. */
  branchHead(r: ActionsRepoRef, branch: string): Promise<string | null>;
}

/** Pages (100 items each) read of a run's jobs or artifacts. */
export const MAX_ACTIONS_PAGES = 10;

const repoPath = (r: ActionsRepoRef) =>
  `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`;

interface RunBody {
  id: number;
  name?: string | null;
  head_sha: string;
  head_branch?: string | null;
  event: string;
  run_attempt?: number;
  status?: string | null;
  conclusion?: string | null;
  run_started_at?: string | null;
  updated_at?: string | null;
  pull_requests?: { number: number }[] | null;
}

interface JobBody {
  id: number;
  name: string;
  conclusion?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

interface ArtifactBody {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
}

export function createActionsSource(
  client: Pick<GitHubAppClient, 'request' | 'download'>,
): ActionsSource {
  async function pages<T>(r: ActionsRepoRef, path: string, key: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= MAX_ACTIONS_PAGES; page++) {
      const body = await client.request<Record<string, unknown>>(
        r.installationId,
        'GET',
        `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
      );
      const items = (body[key] as T[] | undefined) ?? [];
      out.push(...items);
      const total = Number(body.total_count ?? 0);
      if (items.length < 100 || out.length >= total) break;
    }
    return out;
  }

  return {
    async workflowRun(r, runId) {
      let b: RunBody;
      try {
        b = await client.request<RunBody>(
          r.installationId,
          'GET',
          `${repoPath(r)}/actions/runs/${runId}`,
        );
      } catch (e) {
        if (e instanceof GitHubApiError && (e.status === 404 || e.status === 410)) return null;
        throw e;
      }
      const status = b.status ?? 'unknown';
      return {
        id: b.id,
        name: b.name ?? '',
        headSha: b.head_sha,
        headBranch: b.head_branch ?? null,
        event: b.event,
        attempt: b.run_attempt ?? 1,
        status,
        conclusion: b.conclusion ?? null,
        startedAt: b.run_started_at ?? null,
        completedAt: status === 'completed' ? (b.updated_at ?? null) : null,
        prNumbers: (b.pull_requests ?? []).map((p) => p.number).sort((x, y) => x - y),
      };
    },

    async runJobs(r, runId, attempt) {
      const jobs = await pages<JobBody>(
        r,
        `${repoPath(r)}/actions/runs/${runId}/attempts/${attempt}/jobs`,
        'jobs',
      );
      return jobs.map((j) => ({
        id: j.id,
        name: j.name,
        conclusion: j.conclusion ?? null,
        startedAt: j.started_at ?? null,
        completedAt: j.completed_at ?? null,
      }));
    },

    async runArtifacts(r, runId) {
      const artifacts = await pages<ArtifactBody>(
        r,
        `${repoPath(r)}/actions/runs/${runId}/artifacts`,
        'artifacts',
      );
      return artifacts.map((a) => ({
        id: a.id,
        name: a.name,
        sizeInBytes: a.size_in_bytes,
        expired: a.expired,
      }));
    },

    downloadArtifact: (r, artifactId, limits) =>
      client.download(
        r.installationId,
        `${repoPath(r)}/actions/artifacts/${artifactId}/zip`,
        limits,
      ),

    async branchHead(r, branch) {
      try {
        const b = await client.request<{ commit: { sha: string } }>(
          r.installationId,
          'GET',
          `${repoPath(r)}/branches/${encodeURIComponent(branch)}`,
        );
        return b.commit.sha;
      } catch (e) {
        if (e instanceof GitHubApiError && e.status === 404) return null;
        throw e;
      }
    },
  };
}
