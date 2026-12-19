import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';

import { api, call } from '@/lib/api';
import { type GraphParams, STALE, queryKeys } from '@/lib/query';

/** E11. Immutable per (prediction, depth, source, limit). */
export const graphQueryOptions = (predictionId: string, params: GraphParams) =>
  queryOptions({
    queryKey: queryKeys.graph(predictionId, params),
    queryFn: async ({ signal }) => {
      const { data } = await call(() =>
        api.GET('/predictions/{predictionId}/graph', {
          params: {
            path: { predictionId },
            query: { depth: params.depth, limit: params.limit, source: params.source },
          },
          signal,
        }),
      );
      return data;
    },
    staleTime: STALE.graph,
    placeholderData: keepPreviousData,
  });

export function useGraph(predictionId: string, params: GraphParams, enabled = true) {
  return useQuery({ ...graphQueryOptions(predictionId, params), enabled });
}
