import { queryOptions, useQuery } from '@tanstack/react-query';

import { keepNewerDismissals } from '../utils/pendingDismissals';

import { api, call } from '@/lib/api';
import { isAccessLost } from '@/lib/errors';
import { POLL, STALE, queryKeys } from '@/lib/query';
import type { PredictionReportData } from '@/lib/types';

/** AHAL posts its PR comment shortly after the report is ready; many reports never get one. */
const COMMENT_WAIT_MS = 5 * 60_000;

function mayStillGetComment(report: PredictionReportData | undefined): boolean {
  return (
    report !== undefined &&
    !report.commentUrl &&
    // Either side of now: the browser's clock may be behind the server's.
    Math.abs(Date.now() - Date.parse(report.createdAt ?? '')) < COMMENT_WAIT_MS
  );
}

/**
 * E10. The analysis in a report never changes, but `commentUrl` is set once the PR comment is posted,
 * and `items[].dismissed` follows the caller's E12/E13. So it is refetched like other data (304 while
 * nothing changed), and polled while a new report has no comment link yet.
 */
export const predictionQueryOptions = (predictionId: string) =>
  queryOptions({
    queryKey: queryKeys.prediction(predictionId),
    queryFn: async ({ signal, client }) => {
      const requestedAt = performance.now();
      const { data } = await call(() =>
        api.GET('/predictions/{predictionId}', { params: { path: { predictionId } }, signal }),
      );
      return keepNewerDismissals(client, predictionId, data, requestedAt);
    },
    staleTime: STALE.prediction,
    refetchInterval: ({ state }) =>
      mayStillGetComment(state.data) && !isAccessLost(state.error) ? POLL.prediction : false,
  });

export function usePrediction(predictionId: string) {
  return useQuery(predictionQueryOptions(predictionId));
}
