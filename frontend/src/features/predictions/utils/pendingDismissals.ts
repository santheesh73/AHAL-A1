import type { QueryClient } from '@tanstack/react-query';

import { findItemDismissed, setItemDismissed } from './setItemDismissed';

import { invalidateRepoMetrics, queryKeys } from '@/lib/query';
import type { PredictionReportData as PredictionReport } from '@/lib/types';

/** Mutation keys of E12 and E13, so a report refetch can find the ones still in flight. */
export const dismissalKeys = {
  all: (predictionId: string) => ['dismissal', predictionId] as const,
  create: (predictionId: string) => ['dismissal', predictionId, 'create'] as const,
  undo: (predictionId: string) => ['dismissal', predictionId, 'undo'] as const,
};

/** E07 and E14 count dismissals: refresh them once one was stored or undone. */
export function invalidateMetricsOf(client: QueryClient, predictionId: string): void {
  const report = client.getQueryData<PredictionReport>(queryKeys.prediction(predictionId));
  if (report?.repoId) invalidateRepoMetrics(client, report.repoId);
}

/**
 * A report fetched while the user dismisses or restores an item may still have the old `dismissed`
 * of that item. Keeps the optimistic value on screen until the mutation settles.
 */
export function keepPendingDismissals(
  client: QueryClient,
  predictionId: string,
  fetched: PredictionReport,
): PredictionReport {
  const shown = client.getQueryData<PredictionReport>(queryKeys.prediction(predictionId));
  return client
    .getMutationCache()
    .findAll({ mutationKey: dismissalKeys.all(predictionId), status: 'pending' })
    .reduce((report, mutation) => {
      const { itemId } = mutation.state.variables as { itemId: string };
      const dismissed = findItemDismissed(shown, itemId);
      return dismissed === undefined ? report : (setItemDismissed(report, itemId, dismissed) ?? report);
    }, fetched);
}
