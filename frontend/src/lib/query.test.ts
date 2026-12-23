import { describe, expect, it } from 'vitest';

import { ApiError } from './errors';
import { queryKeys, queryRetryDelay, retryOnMount, shouldRetryQuery } from './query';

const err = (status: number, code: ApiError['code'], retryAfter: number | null = null) =>
  new ApiError({ status, code, title: 't', detail: 'd', retryAfter });

describe('queryKeys (spec §5.3)', () => {
  it('builds the documented keys', () => {
    expect(queryKeys.me()).toEqual(['me']);
    expect(queryKeys.repos({ installationId: 'inst_1' })).toEqual(['repos', { installationId: 'inst_1' }]);
    expect(queryKeys.repo('repo_1')).toEqual(['repo', 'repo_1']);
    expect(queryKeys.overview('repo_1', '30d')).toEqual(['overview', 'repo_1', '30d']);
    expect(queryKeys.pr('repo_1', 42)).toEqual(['pr', 'repo_1', 42]);
    expect(queryKeys.prediction('pred_1')).toEqual(['prediction', 'pred_1']);
    expect(queryKeys.graph('pred_1', { depth: 6, limit: 500 })).toEqual(['graph', 'pred_1', 6, 'all', 500]);
    expect(queryKeys.graph('pred_1', { depth: 2, limit: 50, source: 'STATIC' })).toEqual([
      'graph',
      'pred_1',
      2,
      'STATIC',
      50,
    ]);
    expect(queryKeys.accuracy('repo_1')).toEqual(['accuracy', 'repo_1']);
    expect(queryKeys.settings('repo_1')).toEqual(['settings', 'repo_1']);
  });
});

describe('query retries (spec §10)', () => {
  it('retries 5xx and network errors at most twice, never 4xx', () => {
    expect(shouldRetryQuery(0, err(500, 'internal'))).toBe(true);
    expect(shouldRetryQuery(1, err(0, 'network_error'))).toBe(true);
    expect(shouldRetryQuery(2, err(503, 'unavailable'))).toBe(false);
    expect(shouldRetryQuery(0, err(404, 'not_found'))).toBe(false);
    expect(shouldRetryQuery(0, err(403, 'forbidden'))).toBe(false);
    expect(shouldRetryQuery(0, new Error('plain'))).toBe(false);
  });

  it('waits Retry-After on 503, but shows the error when the wait is long', () => {
    expect(shouldRetryQuery(0, err(503, 'unavailable', 5))).toBe(true);
    expect(queryRetryDelay(0, err(503, 'unavailable', 5))).toBe(5000);
    expect(queryRetryDelay(1, err(503, 'unavailable', 0))).toBe(2000);
    expect(queryRetryDelay(0, err(503, 'unavailable'))).toBe(1000);
    expect(shouldRetryQuery(0, err(503, 'unavailable', 30))).toBe(true);
    expect(queryRetryDelay(0, err(503, 'unavailable', 30))).toBe(30_000);
    expect(shouldRetryQuery(0, err(503, 'unavailable', 31))).toBe(false);
    expect(shouldRetryQuery(0, err(503, 'unavailable', 3600))).toBe(false);
  });

  it('a page does not repeat what its loader was just refused, but asks again later', () => {
    const at = (error: unknown, ageMs: number) =>
      retryOnMount({ state: { error, errorUpdatedAt: Date.now() - ageMs } });
    const refused = [err(404, 'not_found'), err(403, 'forbidden'), err(429, 'rate_limited', 5), err(503, 'unavailable', 3600)];
    for (const error of refused) {
      expect(at(error, 100)).toBe(false);
      expect(at(error, 60_000)).toBe(true);
    }
    expect(at(err(500, 'internal'), 100)).toBe(true);
    expect(at(null, 0)).toBe(true);
  });

  it('waits Retry-After on 429, backs off otherwise', () => {
    expect(shouldRetryQuery(0, err(429, 'rate_limited', 3))).toBe(true);
    expect(queryRetryDelay(0, err(429, 'rate_limited', 3))).toBe(3000);
    expect(queryRetryDelay(0, err(500, 'internal'))).toBe(1000);
    expect(queryRetryDelay(1, err(500, 'internal'))).toBe(2000);
  });
});
