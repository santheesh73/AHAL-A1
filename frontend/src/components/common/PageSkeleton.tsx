import { Delayed } from './Delayed';

import { Skeleton } from '@/components/ui/skeleton';


/** Generic page-shaped skeleton: a title, a row of cards and a table block. */
export function PageSkeleton({ cards = 3, rows = 5 }: { cards?: number; rows?: number }) {
  return (
    <Delayed>
      <div role="status" aria-live="polite" aria-label="Loading" className="space-y-6">
        <Skeleton className="h-8 w-64" />
        {cards > 0 && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: cards }, (_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
        )}
        <div className="space-y-2">
          {Array.from({ length: rows }, (_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
        <span className="sr-only">Loading</span>
      </div>
    </Delayed>
  );
}
