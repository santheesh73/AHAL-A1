import { queryOptions, useQuery } from '@tanstack/react-query';

import { isBackfilling } from './useRepos';

import { api, call } from '@/lib/api';
import { POLL, STALE, queryKeys } from '@/lib/query';


/** E06. Polls every 10 s while the repo is backfilling. */
export const repoQueryOptions = (repoId: string) =>
  queryOptions({
    queryKey: queryKeys.repo(repoId),
    queryFn: async ({ signal }) => {
      const { data } = await call(() =>
        api.GET('/repos/{repoId}', { params: { path: { repoId } }, signal }),
      );
      return data;
    },
    staleTime: STALE.repo,
    refetchInterval: (query) =>
      query.state.data && isBackfilling(query.state.data) ? POLL.repo : false,
  });

/** `repoId` may be '' while a caller is still learning it (the prediction page); nothing is fetched then. */
export function useRepo(repoId: string) {
  return useQuery({ ...repoQueryOptions(repoId), enabled: repoId !== '' });
}
