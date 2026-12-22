import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import type { AnalyticsName } from '@/lib/analytics';

/** Copies `text`; the label reads "Copied" for 2 s and is announced (`aria-live="polite"`). */
export function CopyButton({
  text,
  label = 'Copy',
  className,
  analytics,
}: {
  text: string;
  label?: string;
  className?: string;
  /** Spec §16: `data-analytics` name for this copy action. */
  analytics?: AnalyticsName;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      data-analytics={analytics}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true));
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </Button>
  );
}
