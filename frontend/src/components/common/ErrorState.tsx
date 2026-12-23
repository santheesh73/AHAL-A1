import { AlertTriangle, RotateCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { genericErrorText, isApiError } from '@/lib/errors';
import { cn } from '@/lib/utils';

export interface ErrorStateProps {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  className?: string;
}

/** Title, `detail` for 4xx or generic text for 5xx/network, Retry, and the request ID (spec §9). */
export function ErrorState({ error, onRetry, title = "AHAL couldn't load this", className }: ErrorStateProps) {
  const apiError = isApiError(error) ? error : null;
  const clientError = apiError && apiError.status >= 400 && apiError.status < 500;
  const message = clientError && apiError.detail ? apiError.detail : genericErrorText(apiError);
  return (
    <div
      role="alert"
      className={cn(
        'border-status-error/40 bg-status-error-bg flex flex-col items-center gap-3 rounded-lg border px-6 py-10 text-center',
        className,
      )}
    >
      <AlertTriangle aria-hidden="true" className="text-status-error size-8" />
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="max-w-md text-sm">{message}</p>
      {onRetry && (
        <Button type="button" variant="outline" onClick={onRetry}>
          <RotateCw aria-hidden="true" />
          Retry
        </Button>
      )}
      {apiError?.requestId && (
        <p className="text-muted-foreground font-mono text-xs">Request ID {apiError.requestId}</p>
      )}
    </div>
  );
}
