import { queryOptions, useQuery } from '@tanstack/react-query';

import { api, call } from '@/lib/api';
import { POLL, STALE, queryKeys } from '@/lib/query';

/** E14. Polls every 30 s while the backtest is running. */
export const accuracyQueryOptions = (repoId: string) =>
  queryOptions({
    queryKey: queryKeys.accuracy(repoId),
    queryFn: async ({ signal }) => {
      const { data } = await call(() =>
        api.GET('/repos/{repoId}/accuracy', { params: { path: { repoId } }, signal }),
      );
      return data;
    },
    staleTime: STALE.accuracy,
    refetchInterval: (query) =>
      query.state.data?.backtest?.status === 'running' ? POLL.accuracy : false,
  });

export function useAccuracy(repoId: string) {
  return useQuery(accuracyQueryOptions(repoId));
}
