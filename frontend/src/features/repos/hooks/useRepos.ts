import { infiniteQueryOptions, useInfiniteQuery } from '@tanstack/react-query';

import type { Repo } from '@ahal/contracts';

import { api, call } from '@/lib/api';
import { POLL, STALE, queryKeys } from '@/lib/query';

export interface RepoListParams {
  installationId?: string;
  q?: string;
}

export const isBackfilling = (repo: Pick<Repo, 'backfill'>): boolean =>
  repo.backfill.status === 'pending' || repo.backfill.status === 'running';

/** E05, infinite. Polls every 10 s while any loaded repo is backfilling. */
export const reposQueryOptions = (params: RepoListParams) =>
  infiniteQueryOptions({
    queryKey: queryKeys.repos(params),
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await call(() =>
        api.GET('/repos', {
          params: { query: { ...params, cursor: pageParam } },
          signal,
        }),
      );
      return data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: STALE.repos,
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.data.some(isBackfilling)) ? POLL.repos : false,
  });

export function useRepos(params: RepoListParams) {
  return useInfiniteQuery(reposQueryOptions(params));
}
