import { History, TriangleAlert } from 'lucide-react';

import type { RepoTier } from '@ahal/contracts';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TIER_LABEL, TIER_TOOLTIP, labelFor } from '@/lib/labels';
import { cn } from '@/lib/utils';

/** History tier with its tooltip; `low_history` renders as a warning (spec §11). */
export function TierBadge({ tier, className }: { tier: RepoTier; className?: string }) {
  const low = tier === 'low_history';
  const Icon = low ? TriangleAlert : History;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium',
            low
              ? 'border-status-warning/50 bg-status-warning-bg text-status-warning'
              : 'bg-secondary text-secondary-foreground',
            className,
          )}
        >
          <Icon aria-hidden="true" className="size-3" />
          {labelFor(TIER_LABEL, tier)}
        </button>
      </TooltipTrigger>
      <TooltipContent>{labelFor(TIER_TOOLTIP, tier)}</TooltipContent>
    </Tooltip>
  );
}
