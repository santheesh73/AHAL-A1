import { queryOptions, useQuery } from '@tanstack/react-query';

import { getMe } from '@/lib/api';
import { STALE, queryKeys } from '@/lib/query';

/** E04. On /login a 401 is the expected signed-out state; the 401 handler does not redirect there. */
export const meQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.me(),
    queryFn: () => getMe(),
    staleTime: STALE.me,
  });

export function useMe() {
  return useQuery(meQueryOptions());
}
