import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';

import { api, call, csrfToken } from '@/lib/api';

/** E03. Clears the cache and goes to /login whatever the outcome (the session may already be gone). */
export function useLogout() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: () =>
      call(
        () => api.POST('/auth/logout', { params: { header: { 'x-csrf-token': csrfToken() } } }),
        { redirectOn401: false },
      ),
    onSettled: async () => {
      queryClient.clear();
      await router.navigate({ to: '/login' });
    },
  });
}
