import type { RiskBand } from '@ahal/contracts';

import { formatScore } from '@/lib/format';
import { RISK_BAND_LABEL, labelFor, styleFor } from '@/lib/labels';
import { cn } from '@/lib/utils';

/** Default band thresholds (Contract: <30 / 30–65 / >65). */
export const BAND_THRESHOLDS = [30, 65] as const;

const FILL: Record<RiskBand, string> = {
  low: 'bg-risk-low',
  medium: 'bg-risk-medium',
  high: 'bg-risk-high',
};

/** 0–100 bar with the 30 and 65 thresholds marked, filled to `score`, value and band beside it. */
export function ScoreMeter({ score, band, className }: { score: number; band: RiskBand; className?: string }) {
  const value = Math.max(0, Math.min(100, score));
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value)}
        aria-valuetext={`${formatScore(score)} out of 100, ${labelFor(RISK_BAND_LABEL, band)} risk`}
        aria-label="Risk score"
        className="bg-muted relative h-2.5 w-full min-w-24 overflow-hidden rounded-full"
      >
        <div className={cn('h-full rounded-full', styleFor(FILL, band, 'bg-muted-foreground'))} style={{ width: `${value}%` }} />
        {BAND_THRESHOLDS.map((t) => (
          <span
            key={t}
            aria-hidden="true"
            data-threshold={t}
            className="bg-foreground/60 absolute top-0 h-full w-0.5"
            style={{ left: `${t}%` }}
          />
        ))}
      </div>
      <span className="w-20 shrink-0 text-sm font-semibold whitespace-nowrap tabular-nums" aria-hidden="true">
        {formatScore(score)} {labelFor(RISK_BAND_LABEL, band)}
      </span>
    </div>
  );
}
