import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  Gauge,
  LoaderCircle,
  type LucideIcon,
  SquareSplitHorizontal,
} from 'lucide-react';

import type { AnalysisStatus } from '@ahal/contracts';

import { ANALYSIS_STATUS_LABEL, labelFor } from '@/lib/labels';
import { cn } from '@/lib/utils';

const STATUS_STYLE: Record<AnalysisStatus, { icon: LucideIcon; className: string; spin?: boolean }> = {
  queued: { icon: CircleDashed, className: 'text-muted-foreground' },
  running: { icon: LoaderCircle, className: 'text-foreground', spin: true },
  completed: { icon: CircleCheck, className: 'text-status-success' },
  partial: { icon: SquareSplitHorizontal, className: 'text-status-warning' },
  over_budget: { icon: Gauge, className: 'text-status-warning' },
  failed: { icon: CircleX, className: 'text-status-error' },
};

/** For a status newer than this build. */
const UNKNOWN_STYLE: (typeof STATUS_STYLE)[AnalysisStatus] = {
  icon: CircleHelp,
  className: 'text-muted-foreground',
};

/** All six analysis statuses: icon + text, never colour alone. */
export function AnalysisStatusChip({ status, className }: { status: AnalysisStatus; className?: string }) {
  const { icon: Icon, className: tone, spin } = Object.hasOwn(STATUS_STYLE, status)
    ? STATUS_STYLE[status]
    : UNKNOWN_STYLE;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-medium', tone, className)}>
      <Icon aria-hidden="true" className={cn('size-3.5', spin && 'motion-safe:animate-spin')} />
      {labelFor(ANALYSIS_STATUS_LABEL, status)}
    </span>
  );
}
