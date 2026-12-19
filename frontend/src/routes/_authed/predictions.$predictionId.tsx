import { createFileRoute, Link } from '@tanstack/react-router';
import { ExternalLink, TriangleAlert } from 'lucide-react';
import { lazy, Suspense } from 'react';

import { PREDICTION_TABS, type PredictionTab, predictionSearch } from '../-search';
import { RepoFrame } from '../-shell/RepoFrame';

import { ErrorState } from '@/components/common/ErrorState';
import { FieldList, PlaceholderCard } from '@/components/common/PlaceholderCard';
import { QueryView } from '@/components/common/QueryView';
import { RelativeTime } from '@/components/common/RelativeTime';
import { RiskBadge } from '@/components/common/RiskBadge';
import { ShortSha } from '@/components/common/ShortSha';
import { TierBadge } from '@/components/common/TierBadge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useGraph } from '@/features/graph/hooks/useGraph';
import { predictionQueryOptions, usePrediction } from '@/features/predictions/hooks/usePrediction';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { formatCount, formatDurationMs } from '@/lib/format';
import { COPY, ITEM_KIND_LABEL, RISK_TERM_LABEL, SOURCE_LABEL, UNRESOLVED_REASON_LABEL } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';


const GraphCanvas = lazy(() =>
  import('@/features/graph/components/GraphCanvas').then((m) => ({ default: m.GraphCanvas })),
);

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

/** S6 · Prediction report (+ S7 graph tab). F3 builds the panels and the graph. */
function PredictionPage() {
  const { predictionId } = Route.useParams();
  const prediction = usePrediction(predictionId);
  const repo = useRepo(prediction.data?.repoId ?? '');
  const crumb = prediction.data ? `PR #${prediction.data.prNumber} report` : undefined;

  const body = (
    <QueryView query={prediction}>{(report) => <Report report={report} />}</QueryView>
  );
  // The repo frame appears once the report says which repo it belongs to (spec §7).
  return repo.data ? (
    <RepoFrame repo={repo.data} crumb={crumb}>
      {body}
    </RepoFrame>
  ) : (
    body
  );
}

function Report({ report }: { report: PredictionReportData }) {
  const { tab, depth, source, view } = Route.useSearch();
  const navigate = Route.useNavigate();
  const graph = useGraph(report.id ?? '', { depth, source, limit: 500 }, tab === 'graph');
  const { risk } = report;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold">
          <Link
            to="/repos/$repoId/prs/$prNumber"
            params={{ repoId: report.repoId, prNumber: report.prNumber }}
            className="hover:underline"
          >
            PR #{report.prNumber}
          </Link>
        </h2>
        <ShortSha sha={report.headSha} />
        <RelativeTime iso={report.createdAt} />
        <TierBadge tier={report.tier} />
        <span className="text-muted-foreground text-xs">{formatDurationMs(report.durationMs)}</span>
        <span className="ml-auto flex flex-wrap gap-3 text-sm">
          {report.checkRunUrl && (
            <a href={report.checkRunUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
              Check run <ExternalLink aria-hidden="true" className="size-3.5" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
          {report.commentUrl ? (
            <a href={report.commentUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
              PR comment <ExternalLink aria-hidden="true" className="size-3.5" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : (
            <span className="text-muted-foreground">No comment posted (low risk)</span>
          )}
        </span>
      </header>

      {report.warnings.length > 0 && (
        <Alert className="border-status-warning/50 bg-status-warning-bg">
          <TriangleAlert aria-hidden="true" className="text-status-warning" />
          <AlertDescription>
            <ul className="space-y-1">
              {report.warnings.map((w) => (
                <li key={w.code}>{w.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 xl:grid-cols-[22rem_minmax(0,1fr)]">
        {/* F3: RiskPanel with ScoreMeter and contribution bars. */}
        <PlaceholderCard title="Risk" milestone="F3">
          <div className="space-y-3">
            <RiskBadge size="lg" score={risk.score} band={risk.band} calibrated={risk.calibrated} />
            {!risk.calibrated && (
              <p className="text-muted-foreground text-xs">Starting weights {risk.weightsVersion}</p>
            )}
            <ol className="space-y-1">
              {risk.terms.map((t) => (
                <li key={t.name} className={t.contribution === 0 ? 'text-muted-foreground' : undefined}>
                  {RISK_TERM_LABEL[t.name]}: {t.contribution} pts
                </li>
              ))}
            </ol>
          </div>
        </PlaceholderCard>

        <div className="min-w-0 space-y-6">
          {report.summary && (
            <PlaceholderCard title="Summary" milestone="F3">
              <p>{report.summary.text}</p>
              <p className="text-muted-foreground mt-2 text-xs">
                Generated from computed results and checked against the code graph.
              </p>
            </PlaceholderCard>
          )}

          <Tabs
            value={tab}
            onValueChange={(value) =>
              void navigate({ search: (prev) => ({ ...prev, tab: value as PredictionTab }), replace: true })
            }
          >
            <TabsList className="max-w-full justify-start overflow-x-auto">
              {PREDICTION_TABS.map((t) => {
                const count = tabCount(t, report);
                return (
                  <TabsTrigger key={t} value={t}>
                    <span className="tabular-nums">
                      {count === null ? TAB_LABEL[t] : `${TAB_LABEL[t]} (${formatCount(count)})`}
                    </span>
                  </TabsTrigger>
                );
              })}
            </TabsList>

            <TabsContent value="affected" className="pt-4">
              {/* F3: AffectedTable with EvidencePath rows and DismissDialog. */}
              <PlaceholderCard title="Affected" milestone="F3">
                <ol className="space-y-1">
                  {report.items.map((item) => (
                    <li key={item.id} className="font-mono text-xs break-all">
                      {item.rank}. {ITEM_KIND_LABEL[item.kind]} {item.ref.symbol} · {item.ref.file}:{item.ref.line} ·{' '}
                      {SOURCE_LABEL[item.source]}
                      {item.dismissed && ' · marked wrong'}
                    </li>
                  ))}
                </ol>
                {report.itemsTotal > report.items.length && (
                  <p className="text-muted-foreground mt-2 text-xs">
                    Showing top {report.items.length} of {report.itemsTotal}. Open the graph to see all.
                  </p>
                )}
              </PlaceholderCard>
            </TabsContent>

            <TabsContent value="tests" className="pt-4">
              <PlaceholderCard title="Tests" milestone="F3">
                <FieldList
                  fields={[
                    ['Selected', `${report.tests.selectedCount} of ${report.tests.totalTestFiles} test files`],
                    ['Command', <code key="c" className="font-mono text-xs break-all">{report.tests.command}</code>],
                  ]}
                />
              </PlaceholderCard>
            </TabsContent>

            <TabsContent value="gaps" className="pt-4">
              <PlaceholderCard title="Test gaps" milestone="F3">
                {report.testGaps.length === 0
                  ? 'Every changed symbol is reached by at least one test.'
                  : `${report.testGaps.length} changed symbols have no test.`}
              </PlaceholderCard>
            </TabsContent>

            <TabsContent value="unresolved" className="pt-4">
              <PlaceholderCard title="Unresolved" milestone="F3">
                <p className="text-muted-foreground mb-2">{COPY.unresolvedExplanation}</p>
                {report.unresolved.count === 0 ? (
                  <p>AHAL resolved every call in this change.</p>
                ) : (
                  <FieldList
                    fields={Object.entries(report.unresolved.byReason)
                      .filter(([, n]) => n > 0)
                      .map(([reason, n]) => [
                        UNRESOLVED_REASON_LABEL[reason as keyof typeof UNRESOLVED_REASON_LABEL],
                        formatCount(n),
                      ])}
                  />
                )}
              </PlaceholderCard>
            </TabsContent>

            <TabsContent value="graph" className="pt-4">
              {/* F3: GraphControls (depth, source, search, fit, zoom), NodeDetails, GraphListView. */}
              <p className="text-muted-foreground mb-2 text-xs">
                Depth {depth} · {source ?? 'all sources'} · {view === 'list' ? 'list view' : 'graph view'}
              </p>
              {graph.isError ? (
                <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />
              ) : (
                <Suspense fallback={<Skeleton className="h-[480px] w-full" />}>
                  <GraphCanvas graph={graph.data} />
                </Suspense>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}
