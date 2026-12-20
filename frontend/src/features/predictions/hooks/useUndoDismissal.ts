import { useMutation, useQueryClient } from '@tanstack/react-query';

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
 * E13. Optimistic: clears `item.dismissed`. On 404 it stays cleared; on any other error the dismissal is restored; `410` toasts
 * "Undo window has passed" (via notifyApiError).
 */
export function useUndoDismissal(predictionId: string) {
  const queryClient = useQueryClient();
  const key = queryKeys.prediction(predictionId);
  return useMutation({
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
    onError: (error, { itemId }, context) => {
      // 404: the dismissal no longer exists, so the item is not dismissed; keep it cleared.
      if (isApiError(error) && error.code === 'not_found') {
        notifyApiError(error);
        return;
      }
      if (context?.previous !== undefined) {
        const previous = context.previous;
        queryClient.setQueryData<PredictionReport>(key, (r) =>
          setItemDismissed(r, itemId, previous),
        );
      }
      notifyApiError(error);
    },
  });
}
