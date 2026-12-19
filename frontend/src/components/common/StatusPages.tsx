import { Link } from '@tanstack/react-router';
import { FileQuestion, Lock, TriangleAlert } from 'lucide-react';

import { EmptyState } from './EmptyState';

import { Button } from '@/components/ui/button';


/** S10 not found: unknown route or `404 not_found`. */
export function NotFoundPage() {
  return (
    <EmptyState
      icon={FileQuestion}
      title="Page not found"
      description="We couldn't find that. It may not exist or you may not have access."
      action={
        <Button asChild variant="outline">
          <Link to="/repos">Go to repositories</Link>
        </Button>
      }
    />
  );
}

/** S10 forbidden: `403 forbidden` on a page load. */
export function ForbiddenPage() {
  return (
    <EmptyState
      icon={Lock}
      title="No access"
      description="You don't have access to this repository on GitHub."
      action={
        <Button asChild variant="outline">
          <Link to="/repos">Go to repositories</Link>
        </Button>
      }
    />
  );
}

/** S10 crash: render error boundary. */
export function CrashScreen({ requestId }: { requestId?: string | null }) {
  return (
    <main id="main" tabIndex={-1} className="mx-auto flex min-h-svh max-w-lg items-center p-6 outline-none">
      <EmptyState
        className="w-full"
        icon={TriangleAlert}
        title="Something went wrong"
        description={
          <>
            AHAL hit an unexpected problem showing this page.
            {requestId && (
              <span className="mt-2 block font-mono text-xs">Request ID {requestId}</span>
            )}
          </>
        }
        action={
          <Button type="button" onClick={() => window.location.reload()}>
            Reload
          </Button>
        }
      />
    </main>
  );
}
