import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { RepoSettingsPatch } from '@ahal/contracts';

import { api, callWithEtag, csrfToken } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import type { RepoSettingsData as RepoSettings } from '@/lib/types';

interface SettingsEntry {
  data: RepoSettings;
  etag: string | null;
}

export interface SaveSettingsInput {
  patch: RepoSettingsPatch;
  /**
   * ETag of the E15 response the form was built from, not the cache's current one: a background
   * refetch may have moved the cache to someone else's save, and sending that ETag would overwrite it
   * without the 412 the API uses to report the conflict.
   */
  etag: string;
}

/**
 * E16. Not optimistic. Sends `If-Match` with the form's ETag and replaces the cache on 200.
 * Errors (403, 409 gate_not_met, 412, 422) are left to the form (F4) to present.
 */
export function useSaveSettings(repoId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ patch, etag }: SaveSettingsInput) =>
      callWithEtag(() =>
        api.PATCH('/repos/{repoId}/settings', {
          params: {
            path: { repoId },
            header: { 'x-csrf-token': csrfToken(), 'if-match': etag },
          },
          body: patch,
        }),
      ),
    onSuccess: (entry) => {
      queryClient.setQueryData<SettingsEntry>(queryKeys.settings(repoId), entry);
    },
  });
}
