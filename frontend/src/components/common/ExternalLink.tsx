import { ExternalLink as Icon } from 'lucide-react';

import { httpsUrl } from '@/lib/url';
import { cn } from '@/lib/utils';

/** Opens a URL from the API in a new tab; plain text if the URL is not `https:`. */
export function ExternalLink({
  url,
  children,
  className,
}: {
  url: string;
  children: string;
  className?: string;
}) {
  const href = httpsUrl(url);
  if (!href) return <span>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn('inline-flex items-center gap-1 hover:underline', className)}
    >
      {children}
      <Icon aria-hidden="true" className="size-3.5" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
