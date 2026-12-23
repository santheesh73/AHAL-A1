import { QueryClient } from '@tanstack/react-query';
import type { z } from 'zod';

import type {
  GraphQuerySchema,
  ListPullRequestsQuerySchema,
  MetricsWindow,
} from '@ahal/contracts';

import { isApiError } from './errors';
import { notifyApiError } from './useApiErrorHandler';

/** PR-list filters as they appear in the query key (the URL search params, minus paging). */
export type PrFilters = Omit<z.output<typeof ListPullRequestsQuerySchema>, 'cursor' | 'limit'>;
/** E11 query after defaults (depth 6, limit 500); `source` is the raw comma list. */
export type GraphParams = Omit<z.output<typeof GraphQuerySchema>, 'source'> & { source?: string };

/** Query keys (spec §5.3). Every cache read and write goes through these. */
export const queryKeys = {
  me: () => ['me'] as const,
  reposAll: () => ['repos'] as const,
  repos: (params: { installationId?: string; q?: string }) => ['repos', params] as const,
  repo: (repoId: string) => ['repo', repoId] as const,
  overviewAll: (repoId: string) => ['overview', repoId] as const,
  overview: (repoId: string, window: MetricsWindow) => ['overview', repoId, window] as const,
  prsAll: (repoId: string) => ['prs', repoId] as const,
  prs: (repoId: string, filters: PrFilters) => ['prs', repoId, filters] as const,
  pr: (repoId: string, prNumber: number) => ['pr', repoId, prNumber] as const,
  prediction: (predictionId: string) => ['prediction', predictionId] as const,
  graph: (predictionId: string, params: GraphParams) =>
    ['graph', predictionId, params.depth, params.source ?? 'all', params.limit] as const,
  accuracy: (repoId: string) => ['accuracy', repoId] as const,
  settings: (repoId: string) => ['settings', repoId] as const,
};

/** First key segment per endpoint, so the Mock panel can invalidate what a state change affects. */
export const ENDPOINT_QUERY_ROOT: Partial<Record<string, string>> = {
  E04: 'me',
  E05: 'repos',
  E06: 'repo',
  E07: 'overview',
  E08: 'prs',
  E09: 'pr',
  E10: 'prediction',
  E11: 'graph',
  E14: 'accuracy',
  E15: 'settings',
};

export const MAX_QUERY_RETRIES = 2;

/** Retry 5xx / network errors up to twice; 429 and 503 once Retry-After passes (503: only up to 30 s); never other 4xx. */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  if (!isApiError(error)) return false;
  if (error.code === 'rate_limited') {
    notifyApiError(error, { retrying: true });
    return true;
  }
  if (error.isLongWait) return false;
  return error.isRetryable;
}

export function queryRetryDelay(failureCount: number, error: unknown): number {
  const backoff = Math.min(1000 * 2 ** failureCount, 8000);
  if (!isApiError(error) || error.retryAfter === null) return backoff;
  if (error.code === 'rate_limited') return error.retryAfter * 1000;
  // `Retry-After: 0` must not turn into a tight loop against a service that is down.
  if (error.code === 'unavailable') return Math.max(error.retryAfter * 1000, backoff);
  return backoff;
}

/** How long a failed first load counts as "just now" for the page that mounts after it. */
const FRESH_ERROR_MS = 5000;

/**
 * A route's loader and the page it opens use the same query. If the loader's request was refused (4xx)
 * or must wait, the page must not ask again as it mounts; opened later, it does.
 */
export function retryOnMount(query: {
  state: { error: unknown; errorUpdatedAt: number };
}): boolean {
  const { error, errorUpdatedAt } = query.state;
  if (!isApiError(error) || (error.isRetryable && !error.isLongWait)) return true;
  return Date.now() - errorUpdatedAt > FRESH_ERROR_MS;
}

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        retryDelay: queryRetryDelay,
        retryOnMount,
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
      },
      mutations: { retry: false },
    },
  });
}

/** After a write that changes what E07 and E14 report for the repo. Not awaited: nothing waits for it. */
export function invalidateRepoMetrics(queryClient: QueryClient, repoId: string): void {
  void queryClient.invalidateQueries({ queryKey: queryKeys.overviewAll(repoId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.accuracy(repoId) });
}

export const STALE = {
  me: 5 * 60_000,
  repos: 60_000,
  repo: 60_000,
  overview: 60_000,
  prs: 30_000,
  pr: 30_000,
  prediction: 60_000,
  graph: Infinity,
  accuracy: 5 * 60_000,
  settings: 0,
} as const;

export const POLL = {
  repos: 10_000,
  repo: 10_000,
  prs: 15_000,
  pr: 10_000,
  prediction: 15_000,
  accuracy: 30_000,
} as const;
