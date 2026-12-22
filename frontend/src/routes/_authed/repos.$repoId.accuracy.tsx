import { createFileRoute } from '@tanstack/react-router';
import { FlaskConical } from 'lucide-react';

import { EmptyState } from '@/components/common/EmptyState';
import { QueryView } from '@/components/common/QueryView';
import {
  BacktestCard,
  GateCard,
  LiveTrends,
  RecallBaselines,
  RecallBudget,
  TestSelectionTiles,
} from '@/features/accuracy/components/AccuracyPanels';
import { accuracyQueryOptions, useAccuracy } from '@/features/accuracy/hooks/useAccuracy';

export const Route = createFileRoute('/_authed/repos/$repoId/accuracy')({
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(accuracyQueryOptions(params.repoId));
  },
  staticData: { crumb: 'Accuracy' },
  component: AccuracyPage,
});

/** S8 · Accuracy (E14): backtest, baselines, budget curve, test selection, live trends, gate. Charts are lazy, each with a table. */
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
            // Live trends (UNRESOLVED rate) and the gate do not need a backtest: never hide them.
            return (
              <div className="space-y-4">
                <EmptyState
                  icon={FlaskConical}
                  title="No backtest yet"
                  description="AHAL runs a backtest after it finishes indexing history."
                />
                <GateCard gates={gates} />
                <LiveTrends live={live} />
              </div>
            );
          }
          return (
            <div className="space-y-4">
              <div className="grid gap-4 lg:grid-cols-2">
                <BacktestCard backtest={backtest} />
                <div className="grid gap-4">
                  <TestSelectionTiles testSelection={backtest.testSelection} />
                  <GateCard gates={gates} />
                </div>
              </div>
              <RecallBaselines methods={backtest.methods} />
              <RecallBudget curves={backtest.recallCurve} />
              <LiveTrends live={live} />
            </div>
          );
        }}
      </QueryView>
    </div>
  );
}
