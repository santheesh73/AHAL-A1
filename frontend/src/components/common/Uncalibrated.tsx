import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { COPY } from '@/lib/labels';
import { cn } from '@/lib/utils';

/** Dotted-underline "uncalibrated" with the standard tooltip (spec §9, §11). Never hidden. */
export function Uncalibrated({ className }: { className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'text-muted-foreground cursor-help text-xs underline decoration-dotted underline-offset-2',
            className,
          )}
        >
          uncalibrated
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{COPY.uncalibratedTooltip}</TooltipContent>
    </Tooltip>
  );
}
