import { List, Maximize, Network, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { ImpactSourceSchema } from '@ahal/contracts';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SOURCE_LABEL } from '@/lib/labels';
import { SEARCH_MAX } from '@/lib/search';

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
    if (next.length === 0) return; // the last checked box is disabled; keep at least one source
    // All checked means no filter.
    onChange({ source: next.length === SOURCES.length ? undefined : next.join(',') });
  };
  const list = filters.view === 'list';

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <label htmlFor={depthId} className="text-sm font-medium">
          Depth
        </label>
        <DepthSlider id={depthId} depth={filters.depth} onChange={(depth) => onChange({ depth })} />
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
              <Checkbox
                id={id}
                checked={selected.has(s)}
                disabled={selected.size === 1 && selected.has(s)}
                onCheckedChange={(v) => toggleSource(s, v === true)}
              />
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

/** Moves at once on screen; writes the URL (and refetches E11) 200 ms after the last step. */
function DepthSlider({ id, depth, onChange }: { id: string; depth: number; onChange: (depth: number) => void }) {
  const [value, setValue] = useState(depth);
  const [synced, setSynced] = useState(depth);
  if (depth !== synced) {
    setSynced(depth);
    setValue(depth);
  }
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  useEffect(() => {
    if (value === depth) return;
    const t = window.setTimeout(() => onChangeRef.current(value), 200);
    return () => window.clearTimeout(t);
  }, [value, depth]);
  return (
    <>
      <input
        id={id}
        type="range"
        min={1}
        max={6}
        step={1}
        value={value}
        onChange={(e) => setValue(Number(e.target.value))}
        className="accent-foreground w-28"
      />
      <span className="w-4 text-sm tabular-nums" aria-hidden="true">
        {value}
      </span>
    </>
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
  // A ref, so a parent re-render (e.g. a refetch) does not restart the debounce.
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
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
      onChangeRef.current(next);
    }, 300);
    return () => window.clearTimeout(t);
  }, [value, q]);
  return (
    <div className="flex items-center gap-2">
      <Input
        type="search"
        aria-label="Search nodes"
        placeholder="Search nodes"
        maxLength={SEARCH_MAX}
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
