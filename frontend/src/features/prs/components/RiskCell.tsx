import { TriangleAlert } from 'lucide-react';

import { AnalysisStatusChip } from '@/components/common/AnalysisStatusChip';
import { RiskBadge } from '@/components/common/RiskBadge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Schemas } from '@/lib/types';

type Analysis = Schemas['PullRequestSummary']['latestAnalysis'];

/** Risk column status rules (S4). */
export function RiskCell({ analysis }: { analysis: Analysis }) {
  if (!analysis) return <span className="text-muted-foreground text-sm">Not analysed</span>;
  if (analysis.status === 'queued' || analysis.status === 'running') {
    return <AnalysisStatusChip status={analysis.status} />;
  }
  if (analysis.status === 'failed') {
    return <span className="text-status-error text-sm">Analysis failed</span>;
  }
  if (analysis.score === null || analysis.band === null) {
    return <span className="text-muted-foreground text-sm">—</span>;
  }
  const badge = (
    <RiskBadge score={analysis.score} band={analysis.band} calibrated={analysis.calibrated ?? undefined} />
  );
  if (analysis.status === 'partial') {
    return (
      <span className="inline-flex items-center gap-1">
        {badge}
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label="Partial analysis" className="text-status-warning">
              <TriangleAlert aria-hidden="true" className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Some code could not be analysed</TooltipContent>
        </Tooltip>
      </span>
    );
  }
  if (analysis.status === 'over_budget') {
    return (
      <span className="inline-flex items-center gap-1">
        {badge}
        <AnalysisStatusChip status="over_budget" />
      </span>
    );
  }
  return badge;
}
