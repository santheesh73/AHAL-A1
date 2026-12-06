// The GitHub writes AHAL makes for a PR (B6, ADR 0016): one check run per head and one comment per PR, edited in
// place. Rendering is pure (./render); this module only moves text to GitHub.
import { NotImplementedError } from '@ahal/errors';

import type { GitHubAppClient } from './client.js';
import { GitHubApiError } from './issues.js';
import { CHECK_NAME, COMMENT_MARKER, type CheckOutput } from './render/index.js';

export interface CheckRunRef {
  installationId: number;
  owner: string;
  repo: string;
  checkRunId: number;
}

interface RepoRef {
  installationId: number;
  owner: string;
  repo: string;
}

export interface GitHubAdapter {
  /** Creates the AHAL check run for a head SHA, `in_progress`. */
  createCheckRun(input: RepoRef & { headSha: string }): Promise<CheckRunRef & { url: string }>;
  /** Completes the check run (`neutral` or `action_required`). */
  completeCheckRun(ref: CheckRunRef, output: CheckOutput): Promise<void>;
  /** The check run's current summary (to keep it when acknowledging). */
  checkRunSummary(ref: CheckRunRef): Promise<string>;
  /**
   * Edits AHAL's one comment on the PR, or creates it. The stored `commentId` is tried first; if it is gone, the PR's
   * comments are searched for the hidden marker. With `createIfMissing: false` nothing is created (`null`).
   */
  upsertComment(
    input: RepoRef & {
      prNumber: number;
      body: string;
      commentId: number | null;
      createIfMissing: boolean;
    },
  ): Promise<{ commentId: number; url: string } | null>;
  /**
   * A short-lived token for fetching one repository with git: narrowed to that repository and `contents: read`.
   * Never log it.
   */
  gitToken(installationId: number, fullName: string): Promise<string>;
  /** The PR's current head and state on GitHub (when the latest-head key cannot decide). */
  pullRequest(input: RepoRef & { prNumber: number }): Promise<{ headSha: string; open: boolean }>;
  /** Exchanges an OAuth code for a user token (B7). */
  exchangeOAuthCode(code: string): Promise<{ accessToken: string }>;
}

const path = (owner: string, repo: string) =>
  `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

interface CommentBody {
  id: number;
  body?: string;
  html_url: string;
  /** Set on comments an App wrote; only this App's own comment may be edited. */
  performed_via_github_app?: { id: number } | null;
}

/** Pages of PR comments searched for the marker (100 a page) when the stored comment ID is missing. */
const MAX_COMMENT_PAGES = 10;

export function createGitHubAdapter(client: GitHubAppClient): GitHubAdapter {
  const notFound = (e: unknown) => e instanceof GitHubApiError && e.status === 404;
  const appId = Number(client.appId);

  async function findMarked(r: RepoRef, prNumber: number): Promise<number | null> {
    for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
      const comments = await client.request<CommentBody[]>(
        r.installationId,
        'GET',
        `${path(r.owner, r.repo)}/issues/${prNumber}/comments?per_page=100&page=${page}`,
      );
      // Anyone can paste the marker into a comment; only a comment this App wrote is AHAL's.
      const hit = comments.find(
        (c) => c.performed_via_github_app?.id === appId && c.body?.startsWith(COMMENT_MARKER),
      );
      if (hit) return hit.id;
      if (comments.length < 100) return null;
    }
    return null;
  }

  return {
    async createCheckRun({ installationId, owner, repo, headSha }) {
      const r = await client.request<{ id: number; html_url: string }>(
        installationId,
        'POST',
        `${path(owner, repo)}/check-runs`,
        { name: CHECK_NAME, head_sha: headSha, status: 'in_progress' },
      );
      return { installationId, owner, repo, checkRunId: r.id, url: r.html_url };
    },

    async completeCheckRun(ref, out) {
      await client.request(
        ref.installationId,
        'PATCH',
        `${path(ref.owner, ref.repo)}/check-runs/${ref.checkRunId}`,
        {
          status: 'completed',
          conclusion: out.conclusion,
          output: { title: out.title, summary: out.summary.slice(0, 65_000) },
          actions: out.actions,
        },
      );
    },

    async checkRunSummary(ref) {
      const r = await client.request<{ output?: { summary?: string | null } }>(
        ref.installationId,
        'GET',
        `${path(ref.owner, ref.repo)}/check-runs/${ref.checkRunId}`,
      );
      return r.output?.summary ?? '';
    },

    async upsertComment({
      installationId,
      owner,
      repo,
      prNumber,
      body,
      commentId,
      createIfMissing,
    }) {
      const r = { installationId, owner, repo };
      const edit = async (id: number) => {
        const c = await client.request<CommentBody>(
          installationId,
          'PATCH',
          `${path(owner, repo)}/issues/comments/${id}`,
          { body },
        );
        return { commentId: c.id, url: c.html_url };
      };
      if (commentId !== null) {
        try {
          return await edit(commentId);
        } catch (e) {
          if (!notFound(e)) throw e;
        }
      }
      const marked = await findMarked(r, prNumber);
      if (marked !== null) return edit(marked);
      if (!createIfMissing) return null;
      const c = await client.request<CommentBody>(
        installationId,
        'POST',
        `${path(owner, repo)}/issues/${prNumber}/comments`,
        { body },
      );
      return { commentId: c.id, url: c.html_url };
    },

    gitToken: (id, fullName) =>
      client.installationToken(id, {
        repositories: [fullName.slice(fullName.indexOf('/') + 1)],
        permissions: { contents: 'read' },
      }),

    async pullRequest({ installationId, owner, repo, prNumber }) {
      const pr = await client.request<{ state: string; head: { sha: string } }>(
        installationId,
        'GET',
        `${path(owner, repo)}/pulls/${prNumber}`,
      );
      return { headSha: pr.head.sha, open: pr.state === 'open' };
    },

    exchangeOAuthCode: () => Promise.reject(new NotImplementedError('B7', 'exchangeOAuthCode')),
  };
}
