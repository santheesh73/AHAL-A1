import { defaultRangeExtractor, useWindowVirtualizer, type Range } from '@tanstack/react-virtual';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from 'react';

/** Spec §12: tables longer than this render only the rows near the viewport. */
export const VIRTUALIZE_ABOVE = 200;

export interface VirtualRowProps {
  'data-index': number;
  'aria-rowindex'?: number;
  ref?: (el: HTMLTableRowElement | null) => void;
}

/**
 * Window-scrolled row virtualisation for a real `<table>`: rows outside the viewport are replaced
 * by `aria-hidden` spacer rows, so columns, headers, links and native page scrolling stay as they
 * are. At or below {@link VIRTUALIZE_ABOVE} rows every row is rendered and nothing changes.
 *
 * Keyboard: the focused row is always kept rendered (so focus is never lost while scrolling), and
 * overscan keeps the next rows mounted so Tab moves through them in order. Screen readers get the
 * full count through `aria-rowcount` / `aria-rowindex`. Find-in-page only sees rendered rows.
 */
export function useVirtualRows({
  keys,
  columns,
  pinned = null,
  estimateSize = 49,
  threshold = VIRTUALIZE_ABOVE,
}: {
  /** One stable key per row (an id), in display order. Sizes and focus follow keys, not indexes. */
  keys: readonly string[];
  columns: number;
  /** A row kept rendered wherever the user scrolls (e.g. the row whose details are open). */
  pinned?: string | null;
  estimateSize?: number;
  threshold?: number;
}) {
  const count = keys.length;
  const enabled = count > threshold;
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  // The focused row's key: it stays rendered, so focus is never lost while scrolling or re-sorting.
  const focused = useRef<string | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  // Where the table body starts on the page; it moves when content above it changes size.
  useEffect(() => {
    const body = bodyRef.current;
    if (!enabled || !body || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() =>
      setScrollMargin(body.getBoundingClientRect().top + window.scrollY),
    );
    ro.observe(document.body);
    ro.observe(body);
    return () => ro.disconnect();
  }, [enabled]);

  const indexOf = useMemo(() => new Map(keys.map((k, i) => [k, i])), [keys]);
  const getItemKey = useCallback((i: number) => keys[i] ?? i, [keys]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      for (const key of [focused.current, pinned]) {
        const i = key === null ? undefined : indexOf.get(key);
        if (i !== undefined && !indexes.includes(i)) indexes.push(i);
      }
      return indexes.sort((a, b) => a - b);
    },
    [indexOf, pinned],
  );

  const virtualizer = useWindowVirtualizer({
    count,
    estimateSize: () => estimateSize,
    overscan: 10,
    scrollMargin,
    enabled,
    getItemKey,
    rangeExtractor,
  });

  const onFocus = useCallback(
    (e: FocusEvent<HTMLTableSectionElement>) => {
      const row = (e.target as HTMLElement).closest('tr[data-index]');
      const i = row ? Number(row.getAttribute('data-index')) : NaN;
      focused.current = Number.isNaN(i) ? null : (keys[i] ?? null);
    },
    [keys],
  );
  const onBlur = useCallback((e: FocusEvent<HTMLTableSectionElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) focused.current = null;
  }, []);

  const spacer = (key: string, height: number) =>
    height > 0 ? (
      <tr key={key} aria-hidden="true" data-virtual-spacer="">
        <td colSpan={columns} style={{ height, padding: 0, border: 0 }} />
      </tr>
    ) : null;

  function renderRows(renderRow: (index: number, props: VirtualRowProps) => ReactNode): ReactNode {
    if (!enabled) {
      return Array.from({ length: count }, (_, i) => renderRow(i, { 'data-index': i }));
    }
    const items = virtualizer.getVirtualItems();
    if (items.length === 0)
      return Array.from({ length: Math.min(count, 20) }, (_, i) => renderRow(i, rowProps(i)));
    const out: ReactNode[] = [spacer('top', items[0]!.start - scrollMargin)];
    let end = items[0]!.start;
    for (const item of items) {
      out.push(spacer(`gap-${item.index}`, item.start - end));
      out.push(renderRow(item.index, rowProps(item.index)));
      end = item.end;
    }
    out.push(spacer('bottom', virtualizer.getTotalSize() + scrollMargin - end));
    return out;
  }

  function rowProps(i: number): VirtualRowProps {
    return { 'data-index': i, 'aria-rowindex': i + 2, ref: virtualizer.measureElement };
  }

  return {
    virtualized: enabled,
    /** On `<table>` (header row is row 1). */
    tableProps: enabled ? { 'aria-rowcount': count + 1 } : {},
    /** On the header `<tr>`. */
    headerRowProps: enabled ? { 'aria-rowindex': 1 } : {},
    /** On `<tbody>`. */
    bodyProps: { ref: bodyRef, onFocus, onBlur },
    renderRows,
  };
}
