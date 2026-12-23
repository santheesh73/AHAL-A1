import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Schemas } from '@/lib/types';
import { httpsUrl } from '@/lib/url';
import { cn } from '@/lib/utils';

type Ref = Pick<Schemas['SymbolRef'], 'file' | 'line' | 'url'>;

/**
 * Monospace `path/to/file.ts:88` opening `ref.url` (GitHub, pinned to the head SHA) in a new tab.
 * Long paths truncate from the left so the file name stays visible; the full path is in a tooltip.
 * Plain text if the URL is not `https:`.
 */
export function FileLink({ target, className }: { target: Ref; className?: string }) {
  const text = `${target.file}:${target.line}`;
  const href = httpsUrl(target.url);
  if (!href) return <span className={cn('font-mono text-xs break-all', className)}>{text}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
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
