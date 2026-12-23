import type { Mutation, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { findItemDismissed, setItemDismissed, type ItemDismissed } from './setItemDismissed';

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
 * After E12 or E13 got no answer in time, it may or may not have been stored: shows what the API has
 * now, or calls `rollback` if that cannot be loaded either.
 */
export async function showStoredReport(
  client: QueryClient,
  predictionId: string,
  rollback: () => void,
): Promise<void> {
  const queryKey = queryKeys.prediction(predictionId);
  // Replaces a refetch already on its way, which may be older than the write; that one's caller then waits
  // for this one. The query's status cannot tell how it ended: another item's rollback resets it.
  const refetched = client.refetchQueries({ queryKey }, { throwOnError: true });
  // Offline: it runs once the browser is back, and then shows what is stored.
  if (client.getQueryState(queryKey)?.fetchStatus === 'paused') return rollback();
  try {
    await refetched;
  } catch {
    return rollback();
  }
  invalidateMetricsOf(client, predictionId);
  toast.info('No answer in time. The report shows what is saved.');
}

/** What a dismissal or undo keeps while it runs. */
export interface DismissalContext {
  previous: ItemDismissed | undefined;
  /** When the API confirmed it (`performance.now()`). */
  storedAt?: number;
}

/**
 * A report requested at `requestedAt` may still have the old `dismissed` of an item whose dismissal or
 * undo is running, or was stored after that moment: those items keep what is on screen. The request is
 * never cancelled instead, because a 409 or timeout of another item may be waiting for it.
 */
export function keepNewerDismissals(
  client: QueryClient,
  predictionId: string,
  fetched: PredictionReport,
  requestedAt: number,
): PredictionReport {
  const shown = client.getQueryData<PredictionReport>(queryKeys.prediction(predictionId));
  const newer = ({ state }: Mutation) =>
    state.status === 'pending' ||
    ((state.context as DismissalContext | undefined)?.storedAt ?? -Infinity) >= requestedAt;
  return client
    .getMutationCache()
    .findAll({ mutationKey: dismissalKeys.all(predictionId), predicate: newer })
    .reduce((report, mutation) => {
      const { itemId } = mutation.state.variables as { itemId: string };
      const dismissed = findItemDismissed(shown, itemId);
      return dismissed === undefined ? report : (setItemDismissed(report, itemId, dismissed) ?? report);
    }, fetched);
}
