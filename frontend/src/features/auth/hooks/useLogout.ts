import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { toast } from 'sonner';

import { api, call, csrfToken } from '@/lib/api';
import { env } from '@/lib/env';
import { isApiError } from '@/lib/errors';
import { notifyApiError } from '@/lib/useApiErrorHandler';

/**
 * E03. On 204, or 401 (the session was already gone), clears the cache and goes to /login. On any
 * other error the session may still be valid, so the user stays where they are and is told.
 */
export function useLogout() {
  const queryClient = useQueryClient();
  const router = useRouter();

  const signedOut = async () => {
    if (env.VITE_API_MODE === 'mock') {
      // Mock mode: stay signed out until "Sign in" (E04 → 401).
      const { setMockState } = await import('@/mocks/state');
      setMockState('E04', 'error-401');
    }
    queryClient.clear();
    await router.navigate({ to: '/login', search: { returnTo: '/repos' } });
  };

  return useMutation({
    mutationFn: () =>
      call(
        () => api.POST('/auth/logout', { params: { header: { 'x-csrf-token': csrfToken() } } }),
        { redirectOn401: false },
      ),
    onSuccess: signedOut,
    onError: async (error) => {
      if (isApiError(error) && error.status === 401) return signedOut();
      // `csrf_failed` after a refresh means the session changed (another user signed in).
      if (isApiError(error) && error.code === 'csrf_failed') return notifyApiError(error);
      toast.error('Could not sign you out. Try again.', { id: 'logout-failed' });
    },
  });
}
