import { queryOptions, useQuery } from '@tanstack/react-query';

import { isAnalysisInFlight } from './usePrs';

import { api, call } from '@/lib/api';
import { POLL, STALE, queryKeys } from '@/lib/query';


/** E09. Polls every 10 s while the latest analysis is queued or running. */
export const prQueryOptions = (repoId: string, prNumber: number) =>
  queryOptions({
    queryKey: queryKeys.pr(repoId, prNumber),
    queryFn: async ({ signal }) => {
      const { data } = await call(() =>
        api.GET('/repos/{repoId}/prs/{prNumber}', {
          params: { path: { repoId, prNumber } },
          signal,
        }),
      );
      return data;
    },
    staleTime: STALE.pr,
    refetchInterval: (query) =>
      query.state.data && isAnalysisInFlight(query.state.data.pullRequest) ? POLL.pr : false,
  });

export function usePr(repoId: string, prNumber: number) {
  return useQuery(prQueryOptions(repoId, prNumber));
}
