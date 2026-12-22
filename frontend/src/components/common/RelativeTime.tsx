import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatAbsolute, formatRelative } from '@/lib/format';

/** "5 min ago", with the absolute local time in a tooltip and `title`; "—" when null. */
export function RelativeTime({ iso, now }: { iso: string | null | undefined; now?: Date }) {
  if (!iso) return <span>—</span>;
  const absolute = formatAbsolute(iso);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={iso} title={absolute} className="whitespace-nowrap">
          {formatRelative(iso, now)}
        </time>
      </TooltipTrigger>
      <TooltipContent>{absolute}</TooltipContent>
    </Tooltip>
  );
}
