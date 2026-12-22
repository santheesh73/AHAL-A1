import { CircleAlert } from 'lucide-react';

import { Progress } from '@/components/ui/progress';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { BACKFILL_STATUS_LABEL, labelFor } from '@/lib/labels';
import type { Schemas } from '@/lib/types';

/** "Ready" / progress bar with "Indexing history…" / "Failed" with the error in a tooltip (S2). */
export function BackfillProgress({ backfill }: { backfill: Schemas['Repo']['backfill'] }) {
  if (backfill.status === 'completed') {
    return <span className="text-status-success text-sm">{BACKFILL_STATUS_LABEL.completed}</span>;
  }
  if (backfill.status === 'failed') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="text-status-error inline-flex items-center gap-1 text-sm">
            <CircleAlert aria-hidden="true" className="size-4" />
            {BACKFILL_STATUS_LABEL.failed}
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{backfill.error ?? 'History import failed.'}</TooltipContent>
      </Tooltip>
    );
  }
  const percent = Math.round((backfill.progress ?? 0) * 100);
  return (
    <div className="flex min-w-40 items-center gap-2">
      <Progress value={percent} aria-label={`Indexing history, ${percent}%`} className="h-2 w-24" />
      <span className="text-muted-foreground text-xs whitespace-nowrap">
        {labelFor(BACKFILL_STATUS_LABEL, backfill.status)} {percent}%
      </span>
    </div>
  );
}
