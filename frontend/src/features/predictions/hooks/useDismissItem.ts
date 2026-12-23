import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type { CreateDismissalRequest } from '@ahal/contracts';

import { dismissalKeys, invalidateMetricsOf, showStoredReport } from '../utils/pendingDismissals';
import { findItemDismissed, setItemDismissed, type ItemDismissed } from '../utils/setItemDismissed';
import { useUndoDismissal } from './useUndoDismissal';

import { api, call, csrfToken } from '@/lib/api';
import { isApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query';
import type { PredictionReportData as PredictionReport } from '@/lib/types';
import { notifyApiError } from '@/lib/useApiErrorHandler';

export interface DismissItemVars extends CreateDismissalRequest {
  itemId: string;
}

/** Placeholder id while E12 is in flight; replaced by the real dismissal id on success. */
export const PENDING_DISMISSAL_ID = 'dis_pending';

const MAX_UNDO_TOAST_MS = 10_000;

/**
 * E12 "Mark as wrong" (spec §5.4). Optimistic: sets `item.dismissed` in ['prediction', id].
 * - success → real dismissal id, toast with Undo (E13)
 * - 409 conflict → keep it dismissed, "You already marked this", and refetch the stored reason
 * - no answer in time → show what is stored; other errors → roll back and show the error
 */
export function useDismissItem(predictionId: string) {
  const queryClient = useQueryClient();
  const undo = useUndoDismissal(predictionId);
  const key = queryKeys.prediction(predictionId);

  return useMutation({
    mutationKey: dismissalKeys.create(predictionId),
    mutationFn: ({ itemId, reason, note }: DismissItemVars) =>
      call(() =>
        api.POST('/predictions/{predictionId}/items/{itemId}/dismissals', {
          params: { path: { predictionId, itemId }, header: { 'x-csrf-token': csrfToken() } },
          body: note ? { reason, note } : { reason },
        }),
      ),
    onMutate: async ({ itemId, reason }): Promise<{ previous: ItemDismissed | undefined }> => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = findItemDismissed(queryClient.getQueryData<PredictionReport>(key), itemId);
      queryClient.setQueryData<PredictionReport>(key, (r) =>
        setItemDismissed(r, itemId, { dismissalId: PENDING_DISMISSAL_ID, reason }),
      );
      return { previous };
    },
    onSuccess: async ({ data }, { itemId }) => {
      // A report requested before the dismissal was stored must not undo it on screen.
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<PredictionReport>(key, (r) =>
        setItemDismissed(r, itemId, { dismissalId: data.id, reason: data.reason }),
      );
      invalidateMetricsOf(queryClient, predictionId);
      const untilMs = data.undoableUntil ? Date.parse(data.undoableUntil) - Date.now() : 0;
      toast.success('Marked as wrong', {
        duration: Math.max(1000, Math.min(MAX_UNDO_TOAST_MS, untilMs)),
        action: {
          label: 'Undo',
          onClick: () => undo.mutate({ dismissalId: data.id, itemId }),
        },
      });
    },
    onError: (error, { itemId, reason }, context) => {
      if (isApiError(error) && error.code === 'conflict' && error.existingDismissalId) {
        const dismissalId = error.existingDismissalId;
        queryClient.setQueryData<PredictionReport>(key, (r) =>
          setItemDismissed(r, itemId, { dismissalId, reason }),
        );
        toast.info('You already marked this');
        // The stored reason may differ from the one just chosen. Not awaited: the refetch must land
        // after this mutation settles, or it would keep the chosen one.
        void queryClient.invalidateQueries({ queryKey: key });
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
}
