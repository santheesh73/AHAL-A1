import { ArrowDown, ArrowUp } from 'lucide-react';
import { useMemo, useState } from 'react';

import { FileLink } from '@/components/common/FileLink';
import { SourceTag } from '@/components/common/SourceTag';
import { useVirtualRows } from '@/components/common/useVirtualRows';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { EDGE_KIND_LABEL, ITEM_KIND_LABEL, labelFor } from '@/lib/labels';
import type { Schemas } from '@/lib/types';
import { cn } from '@/lib/utils';

type Graph = Schemas['GraphResponse'];
type Node = Graph['nodes'][number];
type SortKey = 'label' | 'kind' | 'depth' | 'source';

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: 'label', label: 'Node' },
  { key: 'kind', label: 'Kind' },
  { key: 'depth', label: 'Depth' },
  { key: 'source', label: 'Source' },
];

/**
 * S7 List view: the same nodes as the canvas, as a sortable table. The screen-reader and keyboard
 * path; API order until a column is sorted.
 */
export function GraphListView({
  graph,
  selected,
  matches,
  onSelect,
}: {
  graph: Graph;
  selected: string | undefined;
  matches: ReadonlySet<string> | null;
  onSelect: (id: string) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' } | null>(null);
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  // Parents: nodes that depend on this one (edges run dependent → dependency), with the edge kind
  // and, as text, whether it is unresolved — the canvas shows that as a dotted line.
  const parents = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of graph.edges) {
      const p = byId.get(e.source);
      if (!p || !byId.has(e.target)) continue;
      const how = [
        labelFor(EDGE_KIND_LABEL, e.edgeKind),
        e.resolution === 'UNRESOLVED' && 'UNRESOLVED',
      ].filter(Boolean);
      m.set(e.target, [...(m.get(e.target) ?? []), `${p.label} (${how.join(', ')})`]);
    }
    return m;
  }, [graph, byId]);

  const rows = useMemo(() => {
    // Every node stays listed, as on the canvas; search marks matches instead of filtering.
    const list = graph.nodes;
    if (!sort) return list;
    const value = (n: Node) => (sort.key === 'kind' ? labelFor(ITEM_KIND_LABEL, n.kind) : n[sort.key]);
    return [...list].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      const c =
        typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : String(va).localeCompare(String(vb));
      return sort.dir === 'asc' ? c : -c;
    });
  }, [graph, sort]);

  // 500-node graphs: only rows near the viewport are rendered (spec §12).
  const keys = useMemo(() => rows.map((n) => n.id), [rows]);
  // The row whose details were opened last stays rendered, so focus can return to it on close.
  const [lastSelected, setLastSelected] = useState(selected);
  if (selected && selected !== lastSelected) setLastSelected(selected);
  const v = useVirtualRows({
    keys,
    pinned: selected ?? lastSelected ?? null,
    columns: COLUMNS.length + 2,
    estimateSize: 39,
  });
  // "+N more" stays open when a virtualised row scrolls out and back in.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleExpanded = (id: string, open: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  const toggleSort = (key: SortKey) =>
    setSort((s) =>
      s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' },
    );

  return (
    <Table aria-label="Graph nodes" {...v.tableProps}>
      <TableHeader>
        <TableRow {...v.headerRowProps}>
          {COLUMNS.map((c) => {
            const active = sort?.key === c.key;
            return (
              <TableHead
                key={c.key}
                aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
              >
                <button
                  type="button"
                  onClick={() => toggleSort(c.key)}
                  className="inline-flex items-center gap-1"
                >
                  {c.label}
                  {active &&
                    (sort.dir === 'asc' ? (
                      <ArrowUp aria-hidden="true" className="size-3.5" />
                    ) : (
                      <ArrowDown aria-hidden="true" className="size-3.5" />
                    ))}
                </button>
              </TableHead>
            );
          })}
          <TableHead>File</TableHead>
          <TableHead>Parents</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody {...v.bodyProps}>
        {v.renderRows((i, rowProps) => {
          const n = rows[i]!;
          const isSelected = n.id === selected;
          const isMatch = matches?.has(n.id) ?? false;
          const flags = [
            n.isChanged && 'changed',
            n.isPublicSurface && 'public',
            n.hasTestGap && 'test gap',
          ].filter(Boolean);
          return (
            <TableRow
              key={n.id}
              {...rowProps}
              data-state={isSelected ? 'selected' : undefined}
              className={cn(isMatch && 'bg-primary/5')}
            >
              <TableCell>
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelect(n.id)}
                  className={cn(
                    'text-left font-medium hover:underline',
                    n.isChanged && 'text-changed',
                  )}
                >
                  {n.label}
                  {flags.length > 0 && (
                    <span className="text-muted-foreground ml-1 text-xs font-normal">
                      ({flags.join(', ')})
                    </span>
                  )}
                </button>
                {isMatch && (
                  <span className="border-primary text-primary ml-2 rounded border px-1 text-xs">
                    Match
                  </span>
                )}
              </TableCell>
              <TableCell>{labelFor(ITEM_KIND_LABEL, n.kind)}</TableCell>
              <TableCell className="tabular-nums">{n.depth}</TableCell>
              <TableCell>
                <SourceTag source={n.source} />
              </TableCell>
              <TableCell className="max-w-64">
                <FileLink target={n.ref} />
              </TableCell>
              <TableCell className="text-muted-foreground max-w-96 min-w-96 text-xs whitespace-normal">
                <Parents
                  labels={parents.get(n.id) ?? []}
                  open={expanded.has(n.id)}
                  onToggle={(open) => toggleExpanded(n.id, open)}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

const PARENTS_SHOWN = 3;

/** The first few parents, then a count, so a hub node does not make its row very tall. */
function Parents({
  labels,
  open,
  onToggle,
}: {
  labels: string[];
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  if (labels.length === 0) return <>—</>;
  const rest = labels.length - PARENTS_SHOWN;
  return (
    <>
      {labels.slice(0, PARENTS_SHOWN).join(', ')}
      {rest > 0 && (
        <details className="mt-0.5" open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
          <summary className="cursor-pointer underline-offset-2 hover:underline">
            +{rest} more
          </summary>
          {labels.slice(PARENTS_SHOWN).join(', ')}
        </details>
      )}
    </>
  );
}
