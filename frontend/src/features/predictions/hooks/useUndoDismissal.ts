import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import {
  dismissalKeys,
  invalidateMetricsOf,
  showStoredReport,
  type DismissalContext,
} from '../utils/pendingDismissals';
import { findItemDismissed, setItemDismissed } from '../utils/setItemDismissed';

import { api, call, csrfToken } from '@/lib/api';
import { isApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query';
import type { PredictionReportData as PredictionReport } from '@/lib/types';
import { notifyApiError } from '@/lib/useApiErrorHandler';

export interface UndoDismissalVars {
  dismissalId: string;
  itemId: string;
}

/**
 * E13. Optimistic: clears `item.dismissed`. On 404 it stays cleared; without an answer in time the
 * stored state is shown; on any other error the dismissal is restored; `410` toasts "Undo window has
 * passed" (via notifyApiError).
 * One undo per dismissal, across the row and the toast: a second one while the first runs would save
 * the already cleared state and "restore" that on error, and after a success it could only get a 404.
 */
export function useUndoDismissal(predictionId: string) {
  const queryClient = useQueryClient();
  const key = queryKeys.prediction(predictionId);
  const mutation = useMutation({
    mutationKey: dismissalKeys.undo(predictionId),
    mutationFn: ({ dismissalId }: UndoDismissalVars) =>
      call(() =>
        api.DELETE('/dismissals/{dismissalId}', {
          params: { path: { dismissalId }, header: { 'x-csrf-token': csrfToken() } },
        }),
      ),
    onMutate: ({ itemId }): DismissalContext => {
      const previous = findItemDismissed(queryClient.getQueryData<PredictionReport>(key), itemId);
      queryClient.setQueryData<PredictionReport>(key, (r) => setItemDismissed(r, itemId, null));
      return { previous };
    },
    onSuccess: (_result, _vars, context) => {
      context.storedAt = performance.now();
      invalidateMetricsOf(queryClient, predictionId);
    },
    onError: (error, { itemId }, context) => {
      // 404: the dismissal no longer exists, so the item is not dismissed; keep it cleared.
      if (isApiError(error) && error.code === 'not_found') {
        notifyApiError(error);
        return;
      }
      const rollback = () => {
        const previous = context?.previous;
        if (previous !== undefined)
          queryClient.setQueryData<PredictionReport>(key, (r) => setItemDismissed(r, itemId, previous));
        notifyApiError(error);
      };
      // Not awaited: the refetch must land after this mutation settles (keepNewerDismissals).
      if (isApiError(error) && error.timedOut) void showStoredReport(queryClient, predictionId, rollback);
      else rollback();
    },
  });

  const { mutate } = mutation;
  const undo = useCallback(
    (vars: UndoDismissalVars) => {
      const running = queryClient.isMutating({
        mutationKey: dismissalKeys.undo(predictionId),
        predicate: (m) =>
          (m.state.variables as UndoDismissalVars | undefined)?.dismissalId === vars.dismissalId,
      });
      if (running > 0) return;
      // Undone already (the toast outlives the row's Undo), or replaced by a newer dismissal.
      const shown = findItemDismissed(
        queryClient.getQueryData<PredictionReport>(queryKeys.prediction(predictionId)),
        vars.itemId,
      );
      if (shown !== undefined && shown?.dismissalId !== vars.dismissalId) return;
      mutate(vars);
    },
    [queryClient, mutate, predictionId],
  );
  return { ...mutation, mutate: undo };
}
