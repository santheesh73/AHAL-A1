import { RiskBadge } from '@/components/common/RiskBadge';
import { ScoreMeter } from '@/components/common/ScoreMeter';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { RISK_TERM_LABEL, labelFor } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';
import { cn } from '@/lib/utils';

/**
 * S6 risk panel. Terms stay in API order (all seven, including zero contributions, shown muted).
 * Bar width is the term's share of the score; the points are always written out.
 */
export function RiskPanel({ risk }: { risk: PredictionReportData['risk'] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Risk</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {/* Generated types allow null here (api-requests.md); the contract never sends it. */}
        {risk.score !== null && risk.band !== null && <ScoreMeter score={risk.score} band={risk.band} />}
        <RiskBadge size="lg" score={risk.score} band={risk.band} calibrated={risk.calibrated} />
        {!risk.calibrated && (
          <p className="text-muted-foreground text-xs">Starting weights {risk.weightsVersion}</p>
        )}
        <ol className="space-y-3" aria-label="Risk terms">
          {risk.terms.map((t) => {
            const share = risk.score ? Math.min(100, (t.contribution / risk.score) * 100) : 0;
            return (
              <li key={t.name} className={cn('space-y-1', t.contribution === 0 && 'text-muted-foreground')}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">{labelFor(RISK_TERM_LABEL, t.name)}</span>
                  <span className="tabular-nums">{t.contribution} pts</span>
                </div>
                <div aria-hidden="true" className="bg-muted h-1.5 overflow-hidden rounded-full">
                  <div className="bg-foreground/70 h-full rounded-full" style={{ width: `${share}%` }} />
                </div>
                <p className="text-muted-foreground text-xs">{t.explanation}</p>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}
