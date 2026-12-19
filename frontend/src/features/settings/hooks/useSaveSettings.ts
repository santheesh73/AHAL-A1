import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { RepoSettingsPatch } from '@ahal/contracts';

import { api, callWithEtag, csrfToken } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import type { RepoSettingsData as RepoSettings } from '@/lib/types';

interface SettingsEntry {
  data: RepoSettings;
  etag: string | null;
}

/**
 * E16. Not optimistic. Sends `If-Match` with the ETag from the cached E15 response and replaces the
 * cache on 200. Errors (403, 409 gate_not_met, 412, 422) are left to the form (F4) to present.
 */
export function useSaveSettings(repoId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: RepoSettingsPatch) => {
      const etag = queryClient.getQueryData<SettingsEntry>(queryKeys.settings(repoId))?.etag;
      return callWithEtag(() =>
        api.PATCH('/repos/{repoId}/settings', {
          params: {
            path: { repoId },
            header: { 'x-csrf-token': csrfToken(), ...(etag ? { 'if-match': etag } : {}) },
          },
          body: patch,
        }),
      );
    },
    onSuccess: (entry) => {
      queryClient.setQueryData<SettingsEntry>(queryKeys.settings(repoId), entry);
    },
  });
}
