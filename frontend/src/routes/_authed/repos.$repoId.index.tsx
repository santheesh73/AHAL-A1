import { createFileRoute, Link } from '@tanstack/react-router';
import { BarChart3 } from 'lucide-react';

import { WindowSchema } from '@ahal/contracts';

import { overviewSearch } from '../-search';

import { EmptyState } from '@/components/common/EmptyState';
import { FieldList, PlaceholderCard } from '@/components/common/PlaceholderCard';
import { QueryView } from '@/components/common/QueryView';
import { SegmentedControl } from '@/components/common/SegmentedControl';
import { Uncalibrated } from '@/components/common/Uncalibrated';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { overviewQueryOptions, useOverview } from '@/features/overview/hooks/useOverview';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { formatCount, formatMinutes, formatRate } from '@/lib/format';


export const Route = createFileRoute('/_authed/repos/$repoId/')({
  validateSearch: overviewSearch,
  loaderDeps: ({ search }) => ({ window: search.window }),
  loader: ({ context, params, deps }) => {
    void context.queryClient.prefetchQuery(overviewQueryOptions(params.repoId, deps.window));
  },
  component: OverviewPage,
});

/** S3 · Repo overview. F1 builds the cards and the risk trend chart. */
function OverviewPage() {
  const { repoId } = Route.useParams();
  const { window } = Route.useSearch();
  const navigate = Route.useNavigate();
  const overview = useOverview(repoId, window);
  const repo = useRepo(repoId);
  const backfilling = repo.data && repo.data.backfill.status !== 'completed';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Overview</h2>
        <SegmentedControl
          label="Time window"
          options={WindowSchema.options.map((w) => ({ value: w, label: w }))}
          value={window}
          onChange={(w) => void navigate({ search: (prev) => ({ ...prev, window: w }) })}
        />
      </div>
      {backfilling && (
        <Alert>
          <AlertDescription>Still indexing history: numbers are partial.</AlertDescription>
        </Alert>
      )}
      <QueryView query={overview}>
        {(data) =>
          data.predictions.total === 0 ? (
            <EmptyState
              icon={BarChart3}
              title="No predictions yet"
              description="AHAL shows numbers here once it has analysed pull requests in this window."
              action={
                <Button asChild variant="outline">
                  <a href="https://docs.ahal.dev/install" target="_blank" rel="noreferrer">
                    Read the install guide
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </Button>
              }
            />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {/* F1: OverviewCards + RiskTrendChart (lazy Recharts) + high-risk shortcut. */}
              <PlaceholderCard title="Predictions" milestone="F1">
                <FieldList
                  fields={[
                    ['Total', formatCount(data.predictions.total)],
                    ['High', formatCount(data.predictions.byBand.high)],
                    ['Medium', formatCount(data.predictions.byBand.medium)],
                    ['Low', formatCount(data.predictions.byBand.low)],
                  ]}
                />
              </PlaceholderCard>
              <PlaceholderCard title="Quality" milestone="F1">
                <FieldList
                  fields={[
                    ['Dismissal rate', formatRate(data.dismissalRate)],
                    ['Unresolved rate', formatRate(data.unresolvedRate)],
                    [
                      'Recall@25',
                      <>
                        {formatRate(data.accuracy.recallAt25)}{' '}
                        {!data.accuracy.calibrated && <Uncalibrated />}
                      </>,
                    ],
                  ]}
                />
              </PlaceholderCard>
              <PlaceholderCard title="CI minutes saved" milestone="F1">
                <FieldList
                  fields={[
                    ['Saved', data.ciMinutesSaved ? formatMinutes(data.ciMinutesSaved.total) : '—'],
                    [
                      'Vs run-all',
                      data.ciMinutesSaved ? formatRate(data.ciMinutesSaved.percentVsRunAll) : '—',
                    ],
                  ]}
                />
              </PlaceholderCard>
              <PlaceholderCard title="Risk trend" milestone="F1">
                {data.riskTrend.length} weeks of data
              </PlaceholderCard>
              <PlaceholderCard title="High-risk PRs" milestone="F1">
                <Link
                  to="/repos/$repoId/prs"
                  params={{ repoId }}
                  search={{ band: 'high' }}
                  className="underline"
                >
                  View high-risk pull requests
                </Link>
              </PlaceholderCard>
            </div>
          )
        }
      </QueryView>
    </div>
  );
}
