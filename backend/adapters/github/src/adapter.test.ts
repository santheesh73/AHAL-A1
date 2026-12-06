import { describe, expect, it } from 'vitest';

import { createGitHubAdapter } from './adapter.js';
import type { GitHubAppClient } from './client.js';
import { GitHubApiError } from './issues.js';
import { COMMENT_MARKER, renderFailedCheck } from './render/index.js';

type Call = { method: string; path: string; body?: unknown };

function fakeClient(handler: (c: Call) => unknown): GitHubAppClient & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    baseUrl: 'http://gh',
    installationToken: () => Promise.resolve('t'),
    request: <T>(_id: number, method: string, path: string, body?: unknown) => {
      const c = { method, path, ...(body === undefined ? {} : { body }) };
      calls.push(c);
      try {
        return Promise.resolve(handler(c) as T);
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
    },
  };
}

const repo = { installationId: 3, owner: 'acme', repo: 'web' };
const comment = (id: number, body: string) => ({ id, body, html_url: `https://gh/c/${id}` });

describe('GitHub adapter', () => {
  it('creates and completes one check run', async () => {
    const c = fakeClient((x) =>
      x.method === 'POST' ? { id: 77, html_url: 'https://gh/runs/77' } : null,
    );
    const gh = createGitHubAdapter(c);
    const ref = await gh.createCheckRun({ ...repo, headSha: 'a'.repeat(40) });
    expect(ref).toEqual({ ...repo, checkRunId: 77, url: 'https://gh/runs/77' });
    await gh.completeCheckRun(ref, renderFailedCheck('boom'));
    expect(c.calls).toEqual([
      {
        method: 'POST',
        path: '/repos/acme/web/check-runs',
        body: { name: 'AHAL risk', head_sha: 'a'.repeat(40), status: 'in_progress' },
      },
      {
        method: 'PATCH',
        path: '/repos/acme/web/check-runs/77',
        body: expect.objectContaining({ status: 'completed', conclusion: 'neutral', actions: [] }),
      },
    ]);
  });

  it('edits the stored comment in place', async () => {
    const c = fakeClient((x) => comment(5, (x.body as { body: string }).body));
    const r = await createGitHubAdapter(c).upsertComment({
      ...repo,
      prNumber: 9,
      body: `${COMMENT_MARKER}\nx`,
      commentId: 5,
      createIfMissing: true,
    });
    expect(r).toEqual({ commentId: 5, url: 'https://gh/c/5' });
    expect(c.calls.map((x) => `${x.method} ${x.path}`)).toEqual([
      'PATCH /repos/acme/web/issues/comments/5',
    ]);
  });

  it('finds the marked comment when the stored one is gone, and never duplicates', async () => {
    const page1 = [
      comment(1, 'hello'),
      ...Array.from({ length: 99 }, (_, i) => comment(100 + i, 'x')),
    ];
    const c = fakeClient((x) => {
      if (x.path.endsWith('/comments/5')) throw new GitHubApiError('gone', 404, null);
      if (x.path.endsWith('&page=1')) return page1;
      if (x.path.endsWith('&page=2')) return [comment(42, `${COMMENT_MARKER}\nold`)];
      return comment(42, 'new');
    });
    const r = await createGitHubAdapter(c).upsertComment({
      ...repo,
      prNumber: 9,
      body: 'new',
      commentId: 5,
      createIfMissing: true,
    });
    expect(r?.commentId).toBe(42);
    expect(c.calls.map((x) => `${x.method} ${x.path}`)).toEqual([
      'PATCH /repos/acme/web/issues/comments/5',
      'GET /repos/acme/web/issues/9/comments?per_page=100&page=1',
      'GET /repos/acme/web/issues/9/comments?per_page=100&page=2',
      'PATCH /repos/acme/web/issues/comments/42',
    ]);
  });

  it('creates a comment only when allowed', async () => {
    const c = fakeClient((x) => (x.method === 'GET' ? [] : comment(8, 'b')));
    const gh = createGitHubAdapter(c);
    const none = await gh.upsertComment({
      ...repo,
      prNumber: 9,
      body: 'b',
      commentId: null,
      createIfMissing: false,
    });
    expect(none).toBeNull();
    const made = await gh.upsertComment({
      ...repo,
      prNumber: 9,
      body: 'b',
      commentId: null,
      createIfMissing: true,
    });
    expect(made).toEqual({ commentId: 8, url: 'https://gh/c/8' });
    expect(c.calls.at(-1)).toEqual({
      method: 'POST',
      path: '/repos/acme/web/issues/9/comments',
      body: { body: 'b' },
    });
  });

  it('rethrows errors other than 404 and reads a check summary', async () => {
    const c = fakeClient((x) => {
      if (x.method === 'PATCH') throw new GitHubApiError('down', 502, null);
      return { output: { summary: 'S' } };
    });
    const gh = createGitHubAdapter(c);
    await expect(
      gh.upsertComment({ ...repo, prNumber: 9, body: 'b', commentId: 5, createIfMissing: true }),
    ).rejects.toThrow('down');
    expect(await gh.checkRunSummary({ ...repo, checkRunId: 1 })).toBe('S');
    expect(await gh.installationToken(3)).toBe('t');
  });
});
