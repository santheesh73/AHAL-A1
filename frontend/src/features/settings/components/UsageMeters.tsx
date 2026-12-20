import { useId } from 'react';

import { RelativeTime } from '@/components/common/RelativeTime';
import { Progress } from '@/components/ui/progress';
import { formatCount } from '@/lib/format';
import type { RepoSettingsData as RepoSettings } from '@/lib/types';

/** S9 read-only usage meters for the current period (E15 `usage` against `budget`). */
export function UsageMeters({ settings }: { settings: RepoSettings }) {
  const { usage, budget } = settings;
  return (
    <section aria-labelledby="usage-heading" className="space-y-4 rounded-lg border p-4">
      <div>
        <h3 id="usage-heading" className="font-semibold">
          Usage this month
        </h3>
        <p className="text-muted-foreground text-xs">
          Since <RelativeTime iso={usage.periodStart} />
        </p>
      </div>
      <Meter
        used={usage.computeMinutesThisMonth}
        limit={budget.computeMinutesPerMonth}
        text={`${formatCount(Math.round(usage.computeMinutesThisMonth))} of ${formatCount(budget.computeMinutesPerMonth)} compute minutes used this month`}
      />
      {budget.llmTokensPerMonth === 0 ? (
        <p className="text-muted-foreground text-sm">LLM summary is off: no token budget.</p>
      ) : (
        <Meter
          used={usage.llmTokensThisMonth}
          limit={budget.llmTokensPerMonth}
          text={`${formatCount(usage.llmTokensThisMonth)} of ${formatCount(budget.llmTokensPerMonth)} LLM tokens used this month`}
        />
      )}
    </section>
  );
}

function Meter({ used, limit, text }: { used: number; limit: number; text: string }) {
  const id = useId();
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div className="space-y-1.5">
      <p id={id} className="text-sm">
        {text}
      </p>
      <Progress value={pct} aria-labelledby={id} />
    </div>
  );
}
