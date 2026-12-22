import { createFileRoute, Link } from '@tanstack/react-router';
import { BarChart3 } from 'lucide-react';
import { useRef } from 'react';

import { WindowSchema } from '@ahal/contracts';

import { overviewSearch } from '../-search';

import { EmptyState } from '@/components/common/EmptyState';
import { PageSkeleton } from '@/components/common/PageSkeleton';
import { QueryView } from '@/components/common/QueryView';
import { SegmentedControl } from '@/components/common/SegmentedControl';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { accuracyQueryOptions } from '@/features/accuracy/hooks/useAccuracy';
import { GetStarted, prefetchOnboarding, useOnboarding } from '@/features/overview/components/GetStarted';
import { OverviewCards } from '@/features/overview/components/OverviewCards';
import { OverviewTrends } from '@/features/overview/components/OverviewTrends';
import { RiskTrend } from '@/features/overview/components/RiskTrend';
import { UnresolvedRate } from '@/features/overview/components/UnresolvedRate';
import { overviewQueryOptions, useOverview } from '@/features/overview/hooks/useOverview';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { isBackfilling } from '@/features/repos/hooks/useRepos';

export const Route = createFileRoute('/_authed/repos/$repoId/')({
  validateSearch: overviewSearch,
  loaderDeps: ({ search }) => ({ window: search.window }),
  loader: ({ context, params, deps }) => {
    void context.queryClient.prefetchQuery(overviewQueryOptions(params.repoId, deps.window));
    void context.queryClient.prefetchQuery(accuracyQueryOptions(params.repoId));
    prefetchOnboarding(context.queryClient, params.repoId);
  },
  component: OverviewPage,
});

/** S3 · Repo overview. */
function OverviewPage() {
  const { repoId } = Route.useParams();
  const { window } = Route.useSearch();
  const navigate = Route.useNavigate();
  const overview = useOverview(repoId, window);
  const repo = useRepo(repoId);
  const backfilling = repo.data !== undefined && isBackfilling(repo.data);
  const heading = useRef<HTMLHeadingElement>(null);
  const onboarding = useOnboarding(repoId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold">
          Overview
        </h2>
        <SegmentedControl
          label="Time window"
          options={WindowSchema.options.map((w) => ({ value: w, label: w }))}
          value={window}
          onChange={(w) => void navigate({ search: (prev) => ({ ...prev, window: w }) })}
        />
      </div>
      {onboarding.state === 'shown' && (
        <GetStarted
          repoId={repoId}
          steps={onboarding.steps}
          onDismiss={() => {
            onboarding.dismiss();
            heading.current?.focus();
          }}
        />
      )}
      {backfilling && (
        <Alert>
          <AlertDescription>Still indexing history: numbers are partial.</AlertDescription>
        </Alert>
      )}
      {/* Until the Get started card knows whether it shows, hold the page: nothing shifts when it appears. */}
      {onboarding.state === 'pending' ? (
        <PageSkeleton />
      ) : (
        <QueryView query={overview}>
          {(data) =>
            data.predictions.total === 0 ? (
              <div className="space-y-6">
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
                <UnresolvedRate rate={data.unresolvedRate} />
                <OverviewTrends repoId={repoId} />
              </div>
            ) : (
              <div className="space-y-6">
                <OverviewCards overview={data} repoId={repoId} />
                <UnresolvedRate rate={data.unresolvedRate} />
                <RiskTrend rows={data.riskTrend} />
                <OverviewTrends repoId={repoId} />
                <p className="text-sm">
                  <Link
                    to="/repos/$repoId/prs"
                    params={{ repoId }}
                    search={{ band: 'high' }}
                    className="underline"
                  >
                    View high-risk pull requests
                  </Link>
                </p>
              </div>
            )
          }
        </QueryView>
      )}
    </div>
  );
}
