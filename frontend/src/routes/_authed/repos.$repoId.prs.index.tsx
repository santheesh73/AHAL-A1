import { createFileRoute, Link } from '@tanstack/react-router';
import { GitPullRequest } from 'lucide-react';

import { PR_STATE_FILTER_OPTIONS, prsSearch } from '../-search';

import { AnalysisStatusChip } from '@/components/common/AnalysisStatusChip';
import { EmptyState } from '@/components/common/EmptyState';
import { PageSkeleton } from '@/components/common/PageSkeleton';
import { QueryView } from '@/components/common/QueryView';
import { RelativeTime } from '@/components/common/RelativeTime';
import { SegmentedControl } from '@/components/common/SegmentedControl';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { RiskCell } from '@/features/prs/components/RiskCell';
import { prsQueryOptions, usePrs } from '@/features/prs/hooks/usePrs';
import { formatCount } from '@/lib/format';
import { PR_STATE_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';


export const Route = createFileRoute('/_authed/repos/$repoId/prs/')({
  validateSearch: prsSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, params, deps }) => {
    void context.queryClient.prefetchInfiniteQuery(prsQueryOptions(params.repoId, deps));
  },
  staticData: { crumb: 'Pull requests' },
  component: PrsPage,
});

// Options and their order come from the contract's E08 `state` enum (open, merged, closed, all).
const STATE_OPTIONS = PR_STATE_FILTER_OPTIONS.map((value) => ({
  value,
  label: value === 'all' ? 'All' : PR_STATE_LABEL[value],
}));

/** S4 · Pull requests. F2 adds the band/status multi-selects, search and risk sort. */
function PrsPage() {
  const { repoId } = Route.useParams();
  const filters = Route.useSearch();
  const navigate = Route.useNavigate();
  const prs = usePrs(repoId, filters);
  const filtered = Boolean(filters.band || filters.status || filters.q || filters.state !== 'open');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Pull requests</h2>
        <SegmentedControl
          label="State"
          options={STATE_OPTIONS}
          value={filters.state}
          onChange={(state) => void navigate({ search: (prev) => ({ ...prev, state }) })}
        />
      </div>
      {/* F2: PrFilters (band, status, q, sort). Active from the URL already: */}
      {(filters.band || filters.status || filters.q) && (
        <p className="text-muted-foreground text-sm">
          Filters: {[filters.band && `band ${filters.band}`, filters.status && `status ${filters.status}`, filters.q && `"${filters.q}"`]
            .filter(Boolean)
            .join(', ')}
        </p>
      )}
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
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Pull request</TableHead>
                    <TableHead>Risk</TableHead>
                    <TableHead className="text-right">Affected</TableHead>
                    <TableHead className="text-right">Tests</TableHead>
                    <TableHead className="text-right">Gaps</TableHead>
                    <TableHead className="text-right">Unresolved</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Updated</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((pr) => {
                    const a = pr.latestAnalysis;
                    return (
                      <TableRow key={pr.id}>
                        <TableCell className="max-w-md">
                          <Link
                            to="/repos/$repoId/prs/$prNumber"
                            params={{ repoId, prNumber: pr.number }}
                            className="block truncate font-medium hover:underline"
                          >
                            #{pr.number} {pr.title}
                          </Link>
                          <span className="text-muted-foreground text-xs">{pr.author.login}</span>
                        </TableCell>
                        <TableCell>
                          <RiskCell analysis={a} />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatCount(a?.itemsTotal)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCount(a?.testsSelected)}</TableCell>
                        <TableCell
                          className={cn(
                            'text-right tabular-nums',
                            (a?.testGaps ?? 0) > 0 && 'text-status-warning font-medium',
                          )}
                        >
                          {formatCount(a?.testGaps)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatCount(a?.unresolved)}</TableCell>
                        <TableCell>{a ? <AnalysisStatusChip status={a.status} /> : '—'}</TableCell>
                        <TableCell>
                          <RelativeTime iso={pr.updatedAt} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {prs.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={prs.isFetchingNextPage}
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
