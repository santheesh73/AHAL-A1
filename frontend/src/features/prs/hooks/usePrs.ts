import { infiniteQueryOptions, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';

import type { PullRequestSummary } from '@ahal/contracts';

import { api, call } from '@/lib/api';
import { POLL, STALE, type PrFilters, queryKeys } from '@/lib/query';

export const isAnalysisInFlight = (pr: Pick<PullRequestSummary, 'latestAnalysis'>): boolean =>
  pr.latestAnalysis?.status === 'queued' || pr.latestAnalysis?.status === 'running';

/** E08, infinite. Polls every 15 s while any loaded row is queued or running. */
export const prsQueryOptions = (repoId: string, filters: PrFilters) =>
  infiniteQueryOptions({
    queryKey: queryKeys.prs(repoId, filters),
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await call(() =>
        api.GET('/repos/{repoId}/prs', {
          params: { path: { repoId }, query: { ...filters, cursor: pageParam } },
          signal,
        }),
      );
      return data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: STALE.prs,
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.data.some(isAnalysisInFlight)) ? POLL.prs : false,
  });

export function usePrs(repoId: string, filters: PrFilters) {
  return useInfiniteQuery(prsQueryOptions(repoId, filters));
}
