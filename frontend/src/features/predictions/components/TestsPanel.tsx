import { CopyButton } from '@/components/common/CopyButton';
import { Badge } from '@/components/ui/badge';
import { ANALYTICS } from '@/lib/analytics';
import { formatCount, formatMinutes } from '@/lib/format';
import { NARROWED_FROM_LABEL, TEST_VIA_LABEL, labelFor } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';

const oneDecimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

/** S6 Tests tab: the exact command with a copy button, the stats, and the selected tests. */
export function TestsPanel({ tests }: { tests: PredictionReportData['tests'] }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-2">
        <code className="bg-muted min-w-0 flex-1 rounded-md p-3 font-mono text-xs break-all">
          {tests.command}
        </code>
        <CopyButton
          text={tests.command}
          label="Copy command"
          analytics={ANALYTICS.copyTestCommand}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span>
          <strong className="tabular-nums">{formatCount(tests.selectedCount)}</strong> of{' '}
          <span className="tabular-nums">{formatCount(tests.totalTestFiles)}</span> test files
        </span>
        {tests.estMinutesSaved !== null ? (
          <span>
            ~
            {tests.estMinutesSaved >= 120
              ? formatMinutes(tests.estMinutesSaved)
              : `${oneDecimal.format(tests.estMinutesSaved)} min`}{' '}
            saved
          </span>
        ) : (
          <span className="text-muted-foreground">Time saved not estimated</span>
        )}
        {tests.narrowedFrom && (
          <Badge variant="outline">
            Narrowed within {labelFor(NARROWED_FROM_LABEL, tests.narrowedFrom)} affected set
          </Badge>
        )}
      </div>
      <ul className="divide-y text-sm">
        {tests.selected.map((t) => (
          <li key={t.testId} className="flex flex-wrap items-center gap-2 py-2">
            <span className="min-w-0 font-mono text-xs break-all">{t.name ?? t.file}</span>
            <Badge variant="outline">{labelFor(TEST_VIA_LABEL, t.via)}</Badge>
          </li>
        ))}
      </ul>
      {tests.selectedCount > tests.selected.length && (
        <p className="text-muted-foreground text-xs">
          Showing {tests.selected.length} of {formatCount(tests.selectedCount)} selected tests. The
          command runs all of them.
        </p>
      )}
    </div>
  );
}
