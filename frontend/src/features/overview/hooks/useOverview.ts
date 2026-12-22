import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';

import type { MetricsWindow } from '@ahal/contracts';

import { api, call } from '@/lib/api';
import { STALE, queryKeys } from '@/lib/query';

/** E07. Keeps the previous window's numbers on screen while a new window loads. */
export const overviewQueryOptions = (repoId: string, window: MetricsWindow) =>
  queryOptions({
    queryKey: queryKeys.overview(repoId, window),
    queryFn: async ({ signal }) => {
      const { data } = await call(() =>
        api.GET('/repos/{repoId}/overview', {
          params: { path: { repoId }, query: { window } },
          signal,
        }),
      );
      return data;
    },
    staleTime: STALE.overview,
    placeholderData: keepPreviousData,
  });

export function useOverview(repoId: string, window: MetricsWindow) {
  return useQuery(overviewQueryOptions(repoId, window));
}
