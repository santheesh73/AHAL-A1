import { List, Maximize, Network, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

import { ImpactSourceSchema } from '@ahal/contracts';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SOURCE_LABEL } from '@/lib/labels';

export interface GraphFilters {
  depth: number;
  source: string | undefined;
  view: 'graph' | 'list';
  q: string | undefined;
}

const SOURCES = ImpactSourceSchema.options;

/** S7 controls. Every value lives in the URL; `onChange` receives a patch. */
export function GraphControls({
  filters,
  matchCount,
  onChange,
  onFit,
  onZoom,
}: {
  filters: GraphFilters;
  matchCount: number | null;
  onChange: (patch: Partial<GraphFilters>) => void;
  onFit: () => void;
  onZoom: (factor: number) => void;
}) {
  const depthId = useId();
  const selected = new Set(filters.source ? filters.source.split(',') : SOURCES);
  const toggleSource = (s: string, on: boolean) => {
    const next = SOURCES.filter((x) => (x === s ? on : selected.has(x)));
    // All (or none) checked means no filter.
    onChange({ source: next.length === 0 || next.length === SOURCES.length ? undefined : next.join(',') });
  };
  const list = filters.view === 'list';

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <label htmlFor={depthId} className="text-sm font-medium">
          Depth
        </label>
        <input
          id={depthId}
          type="range"
          min={1}
          max={6}
          step={1}
          value={filters.depth}
          onChange={(e) => onChange({ depth: Number(e.target.value) })}
          className="accent-foreground w-28"
        />
        <span className="w-4 text-sm tabular-nums" aria-hidden="true">
          {filters.depth}
        </span>
      </div>

      <fieldset className="flex items-center gap-3">
        <legend className="sr-only">Sources</legend>
        <span aria-hidden="true" className="text-sm font-medium">
          Sources
        </span>
        {SOURCES.map((s) => {
          const id = `${depthId}-${s}`;
          return (
            <span key={s} className="inline-flex items-center gap-1.5">
              <Checkbox id={id} checked={selected.has(s)} onCheckedChange={(v) => toggleSource(s, v === true)} />
              <label htmlFor={id} className="font-mono text-xs">
                {SOURCE_LABEL[s]}
              </label>
            </span>
          );
        })}
      </fieldset>

      <GraphSearch q={filters.q} onChange={(q) => onChange({ q })} matchCount={matchCount} />

      <div className="ml-auto flex items-center gap-1">
        {!list && (
          <>
            <Button type="button" variant="outline" size="icon" aria-label="Fit graph" onClick={onFit}>
              <Maximize aria-hidden="true" />
            </Button>
            <Button type="button" variant="outline" size="icon" aria-label="Zoom in" onClick={() => onZoom(1.25)}>
              <ZoomIn aria-hidden="true" />
            </Button>
            <Button type="button" variant="outline" size="icon" aria-label="Zoom out" onClick={() => onZoom(0.8)}>
              <ZoomOut aria-hidden="true" />
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="outline"
          aria-pressed={list}
          onClick={() => onChange({ view: list ? 'graph' : 'list' })}
        >
          {list ? <Network aria-hidden="true" /> : <List aria-hidden="true" />}
          List view
        </Button>
      </div>
    </div>
  );
}

/** Debounced 300 ms into `?q=`; keeps keystrokes typed while the URL write lands (as on S2/S4). */
function GraphSearch({
  q,
  onChange,
  matchCount,
}: {
  q: string | undefined;
  onChange: (q: string | undefined) => void;
  matchCount: number | null;
}) {
  const [value, setValue] = useState(q ?? '');
  const [syncedQ, setSyncedQ] = useState(q);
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
    <div className="flex items-center gap-2">
      <Input
        type="search"
        aria-label="Search nodes"
        placeholder="Search nodes"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="w-48"
      />
      <span className="text-muted-foreground text-xs" role="status">
        {matchCount === null ? '' : `${matchCount} ${matchCount === 1 ? 'match' : 'matches'}`}
      </span>
    </div>
  );
}
