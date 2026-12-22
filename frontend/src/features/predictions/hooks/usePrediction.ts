import { queryOptions, useQuery } from '@tanstack/react-query';

import { api, call } from '@/lib/api';
import { STALE, queryKeys } from '@/lib/query';

/**
 * E10. A report's content is immutable, so it is never refetched on its own (staleTime Infinity).
 * The caller's own dismissals change it (Contract v1.4 ETag note); useDismissItem and
 * useUndoDismissal write those changes into this cache entry directly.
 */
export const predictionQueryOptions = (predictionId: string) =>
  queryOptions({
    queryKey: queryKeys.prediction(predictionId),
    queryFn: async ({ signal }) => {
      const { data } = await call(() =>
        api.GET('/predictions/{predictionId}', { params: { path: { predictionId } }, signal }),
      );
      return data;
    },
    staleTime: STALE.prediction,
  });

export function usePrediction(predictionId: string) {
  return useQuery(predictionQueryOptions(predictionId));
}
