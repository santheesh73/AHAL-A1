import { useEffect, useState } from 'react';

import { ANALYSIS_STATUSES, PrStateSchema, RISK_BANDS } from '@ahal/contracts';

import { MultiToggle } from '@/components/common/MultiToggle';
import { SegmentedControl } from '@/components/common/SegmentedControl';
import { Input } from '@/components/ui/input';
import { ANALYSIS_STATUS_LABEL, PR_STATE_LABEL, RISK_BAND_LABEL } from '@/lib/labels';
import type { PrFilters as Filters } from '@/lib/query';
import { SEARCH_MAX } from '@/lib/search';

// The contract's PR states, then `all` (same order as E08's `state` param).
const STATE_VALUES = [...PrStateSchema.options, 'all'] as const;
const STATE_OPTIONS = STATE_VALUES.map((value) => ({
  value,
  label: value === 'all' ? 'All' : PR_STATE_LABEL[value],
}));
const BAND_OPTIONS = RISK_BANDS.map((value) => ({ value, label: RISK_BAND_LABEL[value] }));
const STATUS_OPTIONS = ANALYSIS_STATUSES.map((value) => ({ value, label: ANALYSIS_STATUS_LABEL[value] }));
const SORT_OPTIONS = [
  { value: 'updated', label: 'Recently updated' },
  { value: 'risk', label: 'Highest risk' },
] as const;

/** S4 filters. Everything lives in the URL: `onChange` receives a patch to merge into the search. */
export function PrFilters({
  filters,
  onChange,
}: {
  filters: Filters;
  onChange: (patch: Partial<Filters>) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          label="State"
          options={STATE_OPTIONS}
          value={filters.state}
          onChange={(state) => onChange({ state })}
        />
        <SegmentedControl
          label="Sort by"
          options={SORT_OPTIONS}
          value={filters.sort}
          onChange={(sort) => onChange({ sort })}
        />
        <PrSearch q={filters.q} onChange={(q) => onChange({ q })} />
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <MultiToggle label="Risk" options={BAND_OPTIONS} value={filters.band} onChange={(band) => onChange({ band })} />
        <MultiToggle
          label="Analysis"
          options={STATUS_OPTIONS}
          value={filters.status}
          onChange={(status) => onChange({ status })}
        />
      </div>
    </div>
  );
}

/** Debounced 300 ms into `?q=`; back/forward changes are adopted (as on the repo list). */
function PrSearch({ q, onChange }: { q: string | undefined; onChange: (q: string | undefined) => void }) {
  const [value, setValue] = useState(q ?? '');
  const [syncedQ, setSyncedQ] = useState(q);
  // What this box last wrote to the URL: when that lands, keep what was typed since.
  const [emitted, setEmitted] = useState(q);
  if (q !== syncedQ) {
    setSyncedQ(q);
    if (q !== emitted) {
      setEmitted(q);
      setValue(q ?? '');
    }
  }
  useEffect(() => {
    const next = value.trim() || undefined;
    if (next === q) return;
    const t = window.setTimeout(() => {
      setEmitted(next);
      onChange(next);
    }, 300);
    return () => window.clearTimeout(t);
  }, [value, q, onChange]);
  return (
    <Input
      type="search"
      aria-label="Search pull requests"
      placeholder="Search pull requests"
      maxLength={SEARCH_MAX}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      className="max-w-xs"
    />
  );
}
