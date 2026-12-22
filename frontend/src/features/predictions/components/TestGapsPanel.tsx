import { FileLink } from '@/components/common/FileLink';
import { ITEM_KIND_LABEL, labelFor } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';

/** S6 Test gaps tab: changed symbols no test reaches. */
export function TestGapsPanel({ gaps }: { gaps: PredictionReportData['testGaps'] }) {
  if (gaps.length === 0) {
    return <p className="text-sm">Every changed symbol is reached by at least one test.</p>;
  }
  return (
    <ul className="divide-y text-sm">
      {gaps.map((g) => (
        <li key={`${g.ref.file}:${g.ref.line}:${g.ref.symbol}`} className="flex flex-wrap items-center gap-2 py-2">
          <span className="text-muted-foreground text-xs">{labelFor(ITEM_KIND_LABEL, g.kind)}</span>
          <span className="font-medium break-all">{g.ref.symbol.split('#').pop()}</span>
          <FileLink target={g.ref} />
        </li>
      ))}
    </ul>
  );
}
