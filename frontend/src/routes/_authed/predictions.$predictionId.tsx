import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect } from 'react';

import { PREDICTION_TABS, type PredictionTab, predictionSearch } from '../-search';
import { RepoFrame } from '../-shell/RepoFrame';

import { QueryView } from '@/components/common/QueryView';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { GraphTab, type GraphTabParams } from '@/features/graph/components/GraphTab';
import { prefetchGraph, preloadGraphWhenIdle } from '@/features/graph/preload';
import { AffectedTable } from '@/features/predictions/components/AffectedTable';
import { ReportHeader } from '@/features/predictions/components/ReportHeader';
import { RiskPanel } from '@/features/predictions/components/RiskPanel';
import { SummaryCard } from '@/features/predictions/components/SummaryCard';
import { TestGapsPanel } from '@/features/predictions/components/TestGapsPanel';
import { TestsPanel } from '@/features/predictions/components/TestsPanel';
import { UnresolvedPanel } from '@/features/predictions/components/UnresolvedPanel';
import { WarningsBanner } from '@/features/predictions/components/WarningsBanner';
import { predictionQueryOptions, usePrediction } from '@/features/predictions/hooks/usePrediction';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { ANALYTICS } from '@/lib/analytics';
import { isAccessLost } from '@/lib/errors';
import { formatCount } from '@/lib/format';
import type { PredictionReportData } from '@/lib/types';

export const Route = createFileRoute('/_authed/predictions/$predictionId')({
  validateSearch: predictionSearch,
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(predictionQueryOptions(params.predictionId));
  },
  component: PredictionPage,
});

const TAB_LABEL: Record<PredictionTab, string> = {
  affected: 'Affected',
  tests: 'Tests',
  gaps: 'Test gaps',
  unresolved: 'Unresolved',
  graph: 'Graph',
};

function tabCount(tab: PredictionTab, r: PredictionReportData): number | null {
  switch (tab) {
    case 'affected':
      return r.itemsTotal;
    case 'tests':
      return r.tests.selectedCount;
    case 'gaps':
      return r.testGaps.length;
    case 'unresolved':
      return r.unresolved.count;
    case 'graph':
      return null;
  }
}

/** S6 · Prediction report (+ S7 graph tab, built in F3). */
function PredictionPage() {
  const { predictionId } = Route.useParams();
  const prediction = usePrediction(predictionId);
  const repo = useRepo(prediction.data?.repoId ?? '');
  // The frame names the repository, so it goes when access to the report or the repository does.
  const lost = isAccessLost(prediction.error) || isAccessLost(repo.error);
  const crumb = prediction.data && !lost ? `PR #${prediction.data.prNumber} report` : undefined;

  const body = (
    <QueryView query={prediction}>
      {(report) => <Report report={report} repoName={repo.data?.fullName} />}
    </QueryView>
  );
  // The repo frame appears once the report says which repo it belongs to (spec §7); the report
  // keeps its place in the tree, so expanded rows and focus survive.
  return (
    <RepoFrame
      repo={lost ? undefined : repo.data}
      // Until E10 names the repo and E06 answers, keep the frame's space (no layout shift).
      pending={!prediction.isError && !repo.isError && !repo.data}
      crumb={crumb}
    >
      {body}
    </RepoFrame>
  );
}

function Report({ report, repoName }: { report: PredictionReportData; repoName?: string }) {
  const { tab, depth, source, view, node, q } = Route.useSearch();
  const navigate = Route.useNavigate();
  const graphParams = { depth, source, view, node, q };
  const onGraphChange = useCallback(
    (patch: Partial<GraphTabParams>) =>
      void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true }),
    [navigate],
  );
  const { risk } = report;
  const queryClient = useQueryClient();
  useEffect(() => preloadGraphWhenIdle(), []);
  const graphIntent = () =>
    prefetchGraph(queryClient, report.id ?? '', { depth, source, limit: 500 });

  return (
    <div className="space-y-6">
      <ReportHeader report={report} repoName={repoName} />
      <WarningsBanner report={report} />

      <div className="grid gap-6 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="self-start">
          <RiskPanel risk={risk} />
        </div>

        <div className="min-w-0 space-y-6">
          <SummaryCard summary={report.summary} />

          <Tabs
            value={tab}
            onValueChange={(value) =>
              void navigate({
                search: (prev) => ({ ...prev, tab: value as PredictionTab }),
                replace: true,
              })
            }
          >
            <TabsList className="max-w-full justify-start overflow-x-auto">
              {PREDICTION_TABS.map((t) => {
                const count = tabCount(t, report);
                return (
                  <TabsTrigger
                    key={t}
                    value={t}
                    data-analytics={t === 'graph' ? ANALYTICS.openGraph : undefined}
                    onPointerEnter={t === 'graph' ? graphIntent : undefined}
                    onFocus={t === 'graph' ? graphIntent : undefined}
                  >
                    <span className="tabular-nums">
                      {count === null ? TAB_LABEL[t] : `${TAB_LABEL[t]} (${formatCount(count)})`}
                    </span>
                  </TabsTrigger>
                );
              })}
            </TabsList>

            <TabsContent value="affected" className="pt-4">
              <AffectedTable report={report} />
            </TabsContent>

            <TabsContent value="tests" className="pt-4">
              <TestsPanel tests={report.tests} />
            </TabsContent>

            <TabsContent value="gaps" className="pt-4">
              <TestGapsPanel gaps={report.testGaps} />
            </TabsContent>

            <TabsContent value="unresolved" className="pt-4">
              <UnresolvedPanel unresolved={report.unresolved} />
            </TabsContent>

            <TabsContent value="graph" className="pt-4">
              {tab === 'graph' && (
                <GraphTab report={report} params={graphParams} onChange={onGraphChange} />
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}
