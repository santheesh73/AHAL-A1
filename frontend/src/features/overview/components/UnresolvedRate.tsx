import { Info } from 'lucide-react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatRate } from '@/lib/format';
import { COPY } from '@/lib/labels';

/** The UNRESOLVED line under the stat cards. Always shown, including at 0% (product rule). */
export function UnresolvedRate({ rate }: { rate: number }) {
  return (
    <p className="flex items-center gap-1.5 text-sm">
      <span>
        <span className="font-medium tabular-nums">{formatRate(rate)}</span> of call edges could not be
        resolved
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="What are unresolved calls?"
            className="text-muted-foreground hover:text-foreground rounded-full"
          >
            <Info aria-hidden="true" className="size-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{COPY.unresolvedExplanation}</TooltipContent>
      </Tooltip>
    </p>
  );
}
