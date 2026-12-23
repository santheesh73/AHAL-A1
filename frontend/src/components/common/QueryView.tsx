import type { ReactNode } from 'react';


import { ErrorState } from './ErrorState';
import { PageSkeleton } from './PageSkeleton';
import { ForbiddenPage, NotFoundPage } from './StatusPages';

import { Button } from '@/components/ui/button';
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
  /** Say so when a refetch fails and older data stays: false for no notice, or the text to show. */
  refreshNotice?: false | string;
}

const STALE_PAGE = "Couldn't load the latest data. This page shows what was loaded before.";

function RefreshNotice({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div
      role="status"
      className="border-status-warning/50 bg-status-warning-bg mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
    >
      {text}
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

/**
 * Loading / error / data switch for one query. Background refetches keep showing the data
 * (spec §10); the skeleton only shows on the first load, after 200 ms. If a refetch fails, the data
 * stays with a notice, except on 403/404: access is gone, so the cached data goes too.
 */
export function QueryView<T>({
  query,
  children,
  skeleton,
  pageErrors = true,
  refreshNotice = STALE_PAGE,
}: QueryViewProps<T>) {
  const apiError = isApiError(query.error) ? query.error : null;
  const accessLost = apiError?.code === 'not_found' || apiError?.code === 'forbidden';
  if (query.data !== undefined && !accessLost) {
    // 401 is handled by the API client. Always two slots, so the notice never remounts the page.
    const notice = query.error && apiError?.status !== 401 ? refreshNotice : false;
    return (
      <>
        {notice ? <RefreshNotice text={notice} onRetry={() => void query.refetch()} /> : null}
        {children(query.data)}
      </>
    );
  }
  if (query.isPending) return <>{skeleton ?? <PageSkeleton />}</>;
  if (pageErrors && apiError?.code === 'not_found') return <NotFoundPage />;
  if (pageErrors && apiError?.code === 'forbidden') return <ForbiddenPage />;
  // 401 is handled by the API client (redirect to /login); render nothing meanwhile.
  if (apiError?.status === 401) return null;
  return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
}
