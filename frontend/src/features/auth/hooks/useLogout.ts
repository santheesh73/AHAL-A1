import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { toast } from 'sonner';

import { api, call, csrfToken, getMe } from '@/lib/api';
import { env } from '@/lib/env';
import { isApiError } from '@/lib/errors';

/**
 * E03. On 204, or 401 (the session was already gone), clears the cache and goes to /login. On any
 * other error the session may still be valid, so the user stays where they are and is told.
 */
export function useLogout() {
  const queryClient = useQueryClient();
  const router = useRouter();

  const sessionIsGone = () =>
    getMe({ redirectOn401: false }).then(
      () => false,
      (error: unknown) => isApiError(error) && error.status === 401,
    );

  const signedOut = async () => {
    if (__AHAL_MOCKS__ && env.VITE_API_MODE === 'mock') {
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
      // No answer in time: the session may be gone. `/me` knows.
      if (isApiError(error) && error.timedOut && (await sessionIsGone())) return signedOut();
      toast.error('Could not sign you out. Try again.', { id: 'logout-failed' });
    },
  });
}
