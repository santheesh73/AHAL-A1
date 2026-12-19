import { queryOptions, useQuery } from '@tanstack/react-query';

import { api, callWithEtag } from '@/lib/api';
import { STALE, queryKeys } from '@/lib/query';

/** E15. Keeps the ETag next to the settings so a save can send `If-Match` (spec §5.4). */
export const settingsQueryOptions = (repoId: string) =>
  queryOptions({
    queryKey: queryKeys.settings(repoId),
    queryFn: ({ signal }) =>
      callWithEtag(() =>
        api.GET('/repos/{repoId}/settings', { params: { path: { repoId } }, signal }),
      ),
    staleTime: STALE.settings,
  });

export function useSettings(repoId: string) {
  return useQuery(settingsQueryOptions(repoId));
}
