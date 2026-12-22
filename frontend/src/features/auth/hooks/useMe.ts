import { queryOptions, useQuery } from '@tanstack/react-query';

import { getMe } from '@/lib/api';
import { STALE, queryKeys } from '@/lib/query';

/** E04. On /login a 401 is the expected signed-out state; the 401 handler does not redirect there. */
export const meQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.me(),
    queryFn: () => getMe(),
    staleTime: STALE.me,
    // Another tab may have signed in as someone else: check on every return to this tab.
    refetchOnWindowFocus: 'always',
    // After a 401 the router marks `/me` signed out; the login page must not refetch it on mount
    // (a session the API still half-honours would bounce back and loop). Sign-in resets the query.
    retryOnMount: false,
  });

export function useMe() {
  return useQuery(meQueryOptions());
}
