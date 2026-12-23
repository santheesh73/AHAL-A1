import type { RiskBand } from '@ahal/contracts';

import { Uncalibrated } from './Uncalibrated';

import { formatScore } from '@/lib/format';
import { RISK_BAND_LABEL, labelFor, styleFor } from '@/lib/labels';
import { cn } from '@/lib/utils';


const BAND_CLASS: Record<RiskBand, string> = {
  low: 'bg-risk-low-bg text-risk-low border-risk-low/40',
  medium: 'bg-risk-medium-bg text-risk-medium border-risk-medium/40',
  high: 'bg-risk-high-bg text-risk-high border-risk-high/40',
};

export interface RiskBadgeProps {
  /** Nullable because the generated client types allow null (api-requests.md); renders "—". */
  score: number | null;
  band: RiskBand | null;
  /** `false` shows "uncalibrated". Leave undefined only where the API gives no calibration flag. */
  calibrated?: boolean;
  size?: 'sm' | 'lg';
  className?: string;
}

/** Band colour plus text label and score; "uncalibrated" shown whenever calibrated is false. */
export function RiskBadge({ score, band, calibrated, size = 'sm', className }: RiskBadgeProps) {
  if (score === null || band === null) {
    return <span className={cn('text-muted-foreground text-sm', className)}>—</span>;
  }
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-md border font-semibold tabular-nums',
          styleFor(BAND_CLASS, band, 'bg-muted text-foreground border-border'),
          size === 'lg' ? 'px-3 py-1.5 text-lg' : 'px-2 py-0.5 text-xs',
        )}
      >
        <span>{labelFor(RISK_BAND_LABEL, band)}</span>
        <span aria-hidden="true">·</span>
        <span>
          {formatScore(score)}
          <span className="sr-only"> out of 100</span>
        </span>
      </span>
      {calibrated === false && <Uncalibrated />}
    </span>
  );
}
