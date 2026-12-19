import { createFileRoute } from '@tanstack/react-router';
import { FlaskConical, LoaderCircle } from 'lucide-react';

import { EmptyState } from '@/components/common/EmptyState';
import { FieldList, PlaceholderCard } from '@/components/common/PlaceholderCard';
import { QueryView } from '@/components/common/QueryView';
import { RelativeTime } from '@/components/common/RelativeTime';
import { accuracyQueryOptions, useAccuracy } from '@/features/accuracy/hooks/useAccuracy';
import { formatCount, formatRate } from '@/lib/format';
import { BASELINE_METHOD_LABEL } from '@/lib/labels';

export const Route = createFileRoute('/_authed/repos/$repoId/accuracy')({
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(accuracyQueryOptions(params.repoId));
  },
  staticData: { crumb: 'Accuracy' },
  component: AccuracyPage,
});

/** S8 · Accuracy. F4 builds the charts (lazy Recharts, each with a table) and the gate card. */
function AccuracyPage() {
  const { repoId } = Route.useParams();
  const accuracy = useAccuracy(repoId);

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-semibold">Accuracy</h2>
      <QueryView query={accuracy} pageErrors={false}>
        {(data) => {
          const { backtest, gates, live } = data;
          if (!backtest) {
            return (
              <EmptyState
                icon={FlaskConical}
                title="No backtest yet"
                description="AHAL runs a backtest after it finishes indexing history."
              />
            );
          }
          return (
            <div className="grid gap-4 md:grid-cols-2">
              <PlaceholderCard title="Backtest" milestone="F4">
                {backtest.status === 'running' && (
                  <p className="mb-2 inline-flex items-center gap-2" role="status">
                    <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />
                    Backtest running. This page updates when it finishes.
                  </p>
                )}
                <FieldList
                  fields={[
                    ['Status', backtest.status],
                    ['Pull requests', formatCount(backtest.prCount)],
                    ['Label tiers', backtest.labelTiers.join(', ')],
                    ['Completed', <RelativeTime key="c" iso={backtest.completedAt} />],
                    [
                      'Preregistration',
                      <code key="h" className="font-mono text-xs break-all">
                        {backtest.preregistrationHash}
                      </code>,
                    ],
                  ]}
                />
              </PlaceholderCard>
              <PlaceholderCard title="Recall vs baselines" milestone="F4">
                <FieldList
                  fields={backtest.methods.map((m) => [
                    BASELINE_METHOD_LABEL[m.method],
                    `R@10 ${formatRate(m.recallAt10)} · R@25 ${formatRate(m.recallAt25)}`,
                  ])}
                />
              </PlaceholderCard>
              <PlaceholderCard title="Recall vs budget" milestone="F4">
                {backtest.recallCurve.length} curves
              </PlaceholderCard>
              <PlaceholderCard title="Test selection" milestone="F4">
                {backtest.testSelection ? (
                  <FieldList
                    fields={[
                      ['Recall', formatRate(backtest.testSelection.recall)],
                      ['CI time saved', formatRate(backtest.testSelection.ciTimeSavedPercent)],
                    ]}
                  />
                ) : (
                  'No test-selection results yet.'
                )}
              </PlaceholderCard>
              <PlaceholderCard title="Live trends" milestone="F4">
                {live.dismissalRateByWeek.length} weeks of dismissal rate,{' '}
                {live.unresolvedRateByWeek.length} weeks of UNRESOLVED rate
              </PlaceholderCard>
              <PlaceholderCard title="Gate" milestone="F4">
                {gates.enforcedTestSelectionEligible ? (
                  <span className="text-status-success">Enforced test selection: Eligible</span>
                ) : (
                  <span>
                    Enforced test selection: Not yet eligible. {gates.reason}
                  </span>
                )}
              </PlaceholderCard>
            </div>
          );
        }}
      </QueryView>
    </div>
  );
}
