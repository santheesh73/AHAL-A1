import { Link } from '@tanstack/react-router';
import { CircleX } from 'lucide-react';

import { AnalysisStatusChip } from '@/components/common/AnalysisStatusChip';
import { RiskBadge } from '@/components/common/RiskBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatCount } from '@/lib/format';
import { ANALYSIS_STATUS_LABEL, labelFor } from '@/lib/labels';
import type { Schemas } from '@/lib/types';

type Analysis = Schemas['PullRequestSummary']['latestAnalysis'];

const COUNTS = [
  ['Affected', 'itemsTotal'],
  ['Tests', 'testsSelected'],
  ['Gaps', 'testGaps'],
  ['Unresolved', 'unresolved'],
] as const;

/**
 * S5 latest-analysis card. `usePr` polls while the analysis is queued or running, so the card
 * switches to the result in place; the status line is announced (spec §12).
 */
export function LatestAnalysisCard({ analysis: a }: { analysis: Analysis }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Latest analysis</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="sr-only" role="status">
          {a ? `Latest analysis: ${labelFor(ANALYSIS_STATUS_LABEL, a.status)}` : ''}
        </p>
        {!a ? (
          <p className="text-muted-foreground">Not analysed yet.</p>
        ) : a.status === 'failed' ? (
          <p className="text-status-error inline-flex items-center gap-2">
            <CircleX aria-hidden="true" className="size-4" />
            AHAL could not analyse this push
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              {a.status !== 'queued' && a.status !== 'running' && (
                <RiskBadge size="lg" score={a.score} band={a.band} calibrated={a.calibrated ?? undefined} />
              )}
              <AnalysisStatusChip status={a.status} />
            </div>
            {a.status === 'partial' && (
              <p className="text-muted-foreground">Some code could not be analysed.</p>
            )}
            {a.status === 'over_budget' && (
              <p className="text-muted-foreground">Over budget: the score uses code structure only.</p>
            )}
            {a.status !== 'queued' && a.status !== 'running' && (
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {COUNTS.map(([label, key]) => (
                  <div key={key}>
                    <dt className="text-muted-foreground text-xs">{label}</dt>
                    <dd className="text-lg font-semibold tabular-nums">{formatCount(a[key])}</dd>
                  </div>
                ))}
              </dl>
            )}
            {a.predictionId && (
              <Button asChild>
                <Link to="/predictions/$predictionId" params={{ predictionId: a.predictionId }}>
                  Open report
                </Link>
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
