import { useCallback } from 'react';
import { toast } from 'sonner';

import { GENERIC_ERROR_TEXT, isApiError, toastMessageFor } from './errors';

/** Toasts an error from a mutation or background action, using the spec §10 copy. */
export function notifyApiError(error: unknown, options: { retrying?: boolean } = {}): void {
  if (!isApiError(error)) {
    toast.error(GENERIC_ERROR_TEXT);
    return;
  }
  const message = toastMessageFor(error, options);
  if (message) {
    toast.error(message, { id: `api-error-${error.code}` });
    return;
  }
  toast.error(error.status >= 500 || error.status === 0 ? GENERIC_ERROR_TEXT : error.detail || error.title, {
    description: error.requestId ? `Request ID ${error.requestId}` : undefined,
  });
}

export function useApiErrorHandler(): (error: unknown) => void {
  return useCallback((error: unknown) => notifyApiError(error), []);
}
