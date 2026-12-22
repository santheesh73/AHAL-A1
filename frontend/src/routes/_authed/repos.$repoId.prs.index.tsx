import { createFileRoute } from '@tanstack/react-router';
import { GitPullRequest } from 'lucide-react';
import { useCallback } from 'react';

import { prsSearch } from '../-search';

import { EmptyState } from '@/components/common/EmptyState';
import { PageSkeleton } from '@/components/common/PageSkeleton';
import { QueryView } from '@/components/common/QueryView';
import { Button } from '@/components/ui/button';
import { PrFilters } from '@/features/prs/components/PrFilters';
import { PrTable } from '@/features/prs/components/PrTable';
import { prsQueryOptions, usePrs } from '@/features/prs/hooks/usePrs';
import { ANALYTICS } from '@/lib/analytics';

export const Route = createFileRoute('/_authed/repos/$repoId/prs/')({
  validateSearch: prsSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, params, deps }) => {
    void context.queryClient.prefetchInfiniteQuery(prsQueryOptions(params.repoId, deps));
  },
  staticData: { crumb: 'Pull requests' },
  component: PrsPage,
});

/** S4 · Pull requests: filters in the URL, rows are real links, "Load more" for paging. */
function PrsPage() {
  const { repoId } = Route.useParams();
  const filters = Route.useSearch();
  const navigate = Route.useNavigate();
  const prs = usePrs(repoId, filters);
  const filtered = Boolean(filters.band || filters.status || filters.q || filters.state !== 'open');
  const onChange = useCallback(
    (patch: Partial<typeof filters>) =>
      void navigate({ search: (prev) => ({ ...prev, ...patch }) }),
    [navigate],
  );

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold">Pull requests</h2>
      <PrFilters filters={filters} onChange={onChange} />
      <QueryView query={prs} skeleton={<PageSkeleton cards={0} rows={8} />} pageErrors={false}>
        {(data) => {
          const rows = data.pages.flatMap((p) => p.data);
          if (rows.length === 0) {
            return (
              <EmptyState
                icon={GitPullRequest}
                title="No pull requests match these filters"
                action={
                  filtered ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void navigate({ search: {} })}
                    >
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            );
          }
          return (
            <>
              <PrTable repoId={repoId} prs={rows} />
              {prs.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={prs.isFetchingNextPage}
                  data-analytics={ANALYTICS.loadMore}
                  onClick={() => void prs.fetchNextPage()}
                >
                  Load more
                </Button>
              )}
            </>
          );
        }}
      </QueryView>
    </div>
  );
}
