import { FileLink } from '@/components/common/FileLink';
import { formatCount } from '@/lib/format';
import { COPY, UNRESOLVED_REASON_LABEL, labelFor } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';

type Reason = keyof typeof UNRESOLVED_REASON_LABEL;

/** S6 Unresolved tab. Never hidden: a count of 0 still says so. */
export function UnresolvedPanel({ unresolved }: { unresolved: PredictionReportData['unresolved'] }) {
  const reasons = (Object.entries(unresolved.byReason) as [Reason, number][]).filter(([, n]) => n > 0);
  const max = Math.max(1, ...reasons.map(([, n]) => n));
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">{COPY.unresolvedExplanation}</p>
      {unresolved.count === 0 ? (
        <p>AHAL resolved every call in this change.</p>
      ) : (
        <>
          <ul className="space-y-2" aria-label="Unresolved calls by reason">
            {reasons.map(([reason, n]) => (
              <li key={reason} className="space-y-1">
                <div className="flex justify-between gap-2">
                  <span>{labelFor(UNRESOLVED_REASON_LABEL, reason)}</span>
                  <span className="tabular-nums">{formatCount(n)}</span>
                </div>
                <div aria-hidden="true" className="bg-muted h-1.5 overflow-hidden rounded-full">
                  <div className="bg-unresolved h-full rounded-full" style={{ width: `${(n / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
          {unresolved.samples.length > 0 && (
            <ul className="divide-y" aria-label="Sample unresolved calls">
              {unresolved.samples.map((s) => (
                <li key={`${s.ref.file}:${s.ref.line}:${s.reason}`} className="flex flex-wrap items-center gap-2 py-2">
                  <FileLink target={s.ref} />
                  <span className="text-muted-foreground text-xs">{labelFor(UNRESOLVED_REASON_LABEL, s.reason)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
