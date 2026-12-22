import { QueryView } from '@/components/common/QueryView';
import { Skeleton } from '@/components/ui/skeleton';
import { Trend } from '@/features/accuracy/components/AccuracyPanels';
import { useAccuracy } from '@/features/accuracy/hooks/useAccuracy';

/**
 * F6 trends over time on S3: weekly dismissal and UNRESOLVED rates from E14, in API order.
 * Has its own loading and error state, so a failing E14 leaves the rest of the overview usable.
 */
export function OverviewTrends({ repoId }: { repoId: string }) {
  const accuracy = useAccuracy(repoId);
  return (
    <section aria-labelledby="overview-trends" className="space-y-3">
      <h3 id="overview-trends" className="text-base font-semibold">
        Trends over time
      </h3>
      <QueryView
        query={accuracy}
        pageErrors={false}
        skeleton={<Skeleton className="h-48 w-full" />}
      >
        {(data) => (
          <div className="grid gap-6 lg:grid-cols-2">
            <Trend
              title="Dismissal rate"
              name="Dismissal rate"
              rows={data.live.dismissalRateByWeek}
              extra="Items shown"
            />
            <Trend
              title="UNRESOLVED rate"
              name="UNRESOLVED rate"
              rows={data.live.unresolvedRateByWeek}
            />
          </div>
        )}
      </QueryView>
    </section>
  );
}
