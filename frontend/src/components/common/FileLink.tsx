import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Schemas } from '@/lib/types';
import { cn } from '@/lib/utils';

type Ref = Pick<Schemas['SymbolRef'], 'file' | 'line' | 'url'>;

/**
 * Monospace `path/to/file.ts:88` opening `ref.url` (GitHub, pinned to the head SHA) in a new tab.
 * Long paths truncate from the left so the file name stays visible; the full path is in a tooltip.
 */
export function FileLink({ target, className }: { target: Ref; className?: string }) {
  const text = `${target.file}:${target.line}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={target.url}
          target="_blank"
          rel="noreferrer"
          className={cn(
            'inline-block max-w-full truncate align-bottom font-mono text-xs hover:underline [direction:rtl]',
            className,
          )}
        >
          <bdi dir="ltr">{text}</bdi>
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </TooltipTrigger>
      <TooltipContent className="font-mono text-xs">{text}</TooltipContent>
    </Tooltip>
  );
}
