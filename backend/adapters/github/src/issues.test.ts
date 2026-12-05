import { describe, expect, it } from 'vitest';

import { closingReferences, createGitHubIssueSource, GitHubApiError } from './issues.js';

type Route = { status?: number; body?: unknown; headers?: Record<string, string> };

function fakeFetch(routes: Record<string, Route>) {
  const calls: { url: string; auth: string | null }[] = [];
  const impl: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const headers = new Headers(init?.headers);
    calls.push({ url, auth: headers.get('authorization') });
    const path = url.replace('https://api.github.com/repos/o/r', '');
    const route = routes[path] ?? { status: 404, body: {} };
    return Promise.resolve(
      new Response(JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: route.headers,
      }),
    );
  };
  return { fetch: impl, calls };
}

const iso = (s: number) => new Date(s * 1000).toISOString();

describe('closingReferences', () => {
  it('finds same-repository closing keywords only', () => {
    expect(
      closingReferences(
        'Fixes #12, closes o/r#3 and resolves other/repo#4.\nfix: #9 Close #12',
        'o',
        'r',
      ),
    ).toEqual([3, 9, 12]);
    expect(closingReferences('see #5, refs #6', 'o', 'r')).toEqual([]);
  });
});

describe('createGitHubIssueSource', () => {
  it('maps commits to merged PRs and PRs to the issues they close', async () => {
    const { fetch, calls } = fakeFetch({
      '/commits/abc/pulls': {
        body: [
          { number: 7, merged_at: iso(10) },
          { number: 3, merged_at: null },
          { number: 2, merged_at: iso(5) },
        ],
      },
      '/pulls/7': { body: { body: 'This fixes #40 and closes #41' } },
      '/pulls/8': { body: { body: null } },
    });
    const src = createGitHubIssueSource({ owner: 'o', repo: 'r', token: 't0k', fetch });
    expect(await src.pullsOf('abc')).toEqual([
      { number: 2, mergedAt: 5 },
      { number: 7, mergedAt: 10 },
    ]);
    expect(await src.linkedIssues(7)).toEqual([40, 41]);
    expect(await src.linkedIssues(8)).toEqual([]);
    expect(await src.linkedIssues(99)).toEqual([]);
    expect(calls[0]!.auth).toBe('Bearer t0k');
  });

  it('reports bug issues with the time the bug label was last applied', async () => {
    const { fetch } = fakeFetch({
      '/issues/1': {
        body: { number: 1, created_at: iso(100), labels: [{ name: 'type: bug' }, 'p1'] },
      },
      '/issues/1/events?per_page=100&page=1': {
        body: [
          { event: 'labeled', created_at: iso(150), label: { name: 'type: bug' } },
          { event: 'labeled', created_at: iso(170), label: { name: 'p1' } },
          { event: 'labeled', created_at: iso(200), label: { name: 'type: bug' } },
        ],
      },
      '/issues/2': { body: { number: 2, created_at: iso(100), labels: [{ name: 'feature' }] } },
      '/issues/3': { body: { number: 3, created_at: iso(100), pull_request: {}, labels: [] } },
      '/issues/4': { body: { number: 4, created_at: iso(100), labels: [{ name: 'bug' }] } },
      '/issues/4/events?per_page=100&page=1': { body: [] },
    });
    const src = createGitHubIssueSource({ owner: 'o', repo: 'r', fetch });
    expect(await src.issue(1)).toEqual({
      number: 1,
      createdAt: 100,
      isBug: true,
      bugLabeledAt: 200,
    });
    expect(await src.issue(2)).toEqual({
      number: 2,
      createdAt: 100,
      isBug: false,
      bugLabeledAt: null,
    });
    expect(await src.issue(3)).toBeNull();
    expect(await src.issue(5)).toBeNull();
    // Label present but its application time unknown: not used (it could postdate any cutoff).
    expect(await src.issue(4)).toEqual({
      number: 4,
      createdAt: 100,
      isBug: false,
      bugLabeledAt: null,
    });
  });

  it('pages issue events', async () => {
    const page1 = Array.from({ length: 100 }, () => ({ event: 'commented', created_at: iso(1) }));
    const { fetch } = fakeFetch({
      '/issues/1': { body: { number: 1, created_at: iso(100), labels: [{ name: 'bug' }] } },
      '/issues/1/events?per_page=100&page=1': { body: page1 },
      '/issues/1/events?per_page=100&page=2': {
        body: [{ event: 'labeled', created_at: iso(300), label: { name: 'bug' } }],
      },
    });
    const src = createGitHubIssueSource({ owner: 'o', repo: 'r', fetch });
    expect((await src.issue(1))?.bugLabeledAt).toBe(300);
    // With the page cap reached on a full page, a later re-label could be missing: not used.
    const capped = createGitHubIssueSource({ owner: 'o', repo: 'r', fetch, maxEventPages: 1 });
    expect(await capped.issue(1)).toMatchObject({ isBug: false, bugLabeledAt: null });
  });

  it('raises rate limits and server errors as GitHubApiError', async () => {
    const { fetch } = fakeFetch({
      '/pulls/1': {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1234' },
      },
      '/pulls/2': { status: 500 },
    });
    const src = createGitHubIssueSource({ owner: 'o', repo: 'r', fetch });
    const limited = await src.linkedIssues(1).catch((e: unknown) => e);
    expect(limited).toBeInstanceOf(GitHubApiError);
    expect((limited as GitHubApiError).rateLimited).toBe(true);
    expect((limited as GitHubApiError).rateLimitReset).toBe(1234);
    const failed = await src.linkedIssues(2).catch((e: unknown) => e);
    expect((failed as GitHubApiError).rateLimited).toBe(false);
    expect((failed as GitHubApiError).status).toBe(500);
  });
});
