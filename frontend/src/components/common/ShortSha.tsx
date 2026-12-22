import { useEffect, useState } from 'react';

import { shortSha } from '@/lib/format';
import { cn } from '@/lib/utils';

/** First 7 characters, monospace; click copies the full SHA. */
export function ShortSha({ sha, className }: { sha: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      title={`Copy ${sha}`}
      aria-label={`Commit ${shortSha(sha)}, copy full SHA`}
      className={cn('hover:bg-muted rounded px-1 font-mono text-xs', className)}
      onClick={() => {
        void navigator.clipboard?.writeText(sha).then(() => setCopied(true));
      }}
    >
      {shortSha(sha)}
      <span aria-live="polite" className="sr-only">
        {copied ? 'Copied' : ''}
      </span>
    </button>
  );
}
