import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { dismissalKeys, invalidateMetricsOf, showStoredReport } from '../utils/pendingDismissals';
import { findItemDismissed, setItemDismissed, type ItemDismissed } from '../utils/setItemDismissed';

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
 * E13. Optimistic: clears `item.dismissed`. On 404 it stays cleared; without an answer in time the stored state is shown; on any other error the dismissal is restored; `410` toasts
 * "Undo window has passed" (via notifyApiError).
 * A second undo of the same dismissal while one is running (double click, or the row and the toast) is
 * ignored: it would save the already cleared state and "restore" that on error.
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
    onMutate: async ({ itemId }): Promise<{ previous: ItemDismissed | undefined }> => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = findItemDismissed(queryClient.getQueryData<PredictionReport>(key), itemId);
      queryClient.setQueryData<PredictionReport>(key, (r) => setItemDismissed(r, itemId, null));
      return { previous };
    },
    // A report requested before the undo was stored must not bring the dismissal back.
    onSuccess: async () => {
      await queryClient.cancelQueries({ queryKey: key });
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
      // Not awaited: the refetch must land after this mutation settles (keepPendingDismissals).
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
      if (running === 0) mutate(vars);
    },
    [queryClient, mutate, predictionId],
  );
  return { ...mutation, mutate: undo };
}
