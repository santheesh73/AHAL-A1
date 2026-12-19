import type { ReactNode } from 'react';


import { ErrorState } from './ErrorState';
import { PageSkeleton } from './PageSkeleton';
import { ForbiddenPage, NotFoundPage } from './StatusPages';

import { isApiError } from '@/lib/errors';

interface QueryLike<T> {
  data: T | undefined;
  error: unknown;
  isPending: boolean;
  refetch: () => unknown;
}

export interface QueryViewProps<T> {
  query: QueryLike<T>;
  children: (data: T) => ReactNode;
  skeleton?: ReactNode;
  /** 404/403 render the S10 pages (page loads); off for sections inside a page. */
  pageErrors?: boolean;
}

/**
 * Loading / error / data switch for one query. Background refetches keep showing the data
 * (spec §10); the skeleton only shows on the first load, after 200 ms.
 */
export function QueryView<T>({ query, children, skeleton, pageErrors = true }: QueryViewProps<T>) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.isPending) return <>{skeleton ?? <PageSkeleton />}</>;
  if (pageErrors && isApiError(query.error)) {
    if (query.error.code === 'not_found') return <NotFoundPage />;
    if (query.error.code === 'forbidden') return <ForbiddenPage />;
  }
  // 401 is handled by the API client (redirect to /login); render nothing meanwhile.
  if (isApiError(query.error) && query.error.status === 401) return null;
  return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
}
