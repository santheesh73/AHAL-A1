import type { ImpactSource } from '@ahal/contracts';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { COPY, SOURCE_LABEL, labelFor, styleFor } from '@/lib/labels';
import { cn } from '@/lib/utils';

const TONE: Record<ImpactSource, string> = {
  STATIC: 'border-source-static text-source-static',
  HISTORY: 'border-source-history text-source-history',
  BOTH: 'border-source-both text-source-both',
};

/** Small outlined `STATIC` / `HISTORY` / `BOTH` tag with the standard tooltip. */
export function SourceTag({ source, className }: { source: ImpactSource; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'rounded border px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none font-medium tracking-wide',
            styleFor(TONE, source, 'border-border text-muted-foreground'),
            className,
          )}
        >
          {labelFor(SOURCE_LABEL, source)}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{COPY.sourceTooltip}</TooltipContent>
    </Tooltip>
  );
}
