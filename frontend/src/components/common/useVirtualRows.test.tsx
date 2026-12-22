import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useVirtualRows, VIRTUALIZE_ABOVE } from './useVirtualRows';

function Rows({ count, pinned }: { count: number; pinned?: string }) {
  const keys = Array.from({ length: count }, (_, i) => `k${i}`);
  const v = useVirtualRows({ keys, pinned, columns: 2, estimateSize: 40 });
  return (
    <table aria-label="Rows" {...v.tableProps}>
      <thead>
        <tr {...v.headerRowProps}>
          <th>Name</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody {...v.bodyProps}>
        {v.renderRows((i, props) => (
          <tr key={i} {...props}>
            <td>Row {i}</td>
            <td>
              <button type="button">Open {i}</button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const rendered = () => screen.queryAllByRole('button').length;

beforeEach(() => {
  // jsdom has no layout: give every row a height so the window virtualizer can measure.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    height: 40,
    width: 800,
    top: 0,
    left: 0,
    right: 800,
    bottom: 40,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }));
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
});
afterEach(() => vi.restoreAllMocks());

describe('useVirtualRows', () => {
  it(`renders every row at or below ${VIRTUALIZE_ABOVE}, without ARIA row counts`, () => {
    render(<Rows count={VIRTUALIZE_ABOVE} />);
    expect(rendered()).toBe(VIRTUALIZE_ABOVE);
    expect(screen.getByRole('table')).not.toHaveAttribute('aria-rowcount');
  });

  it('above the threshold renders a window of rows, spacers and the full row count', () => {
    render(<Rows count={500} />);
    const n = rendered();
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(100);
    expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '501');
    expect(screen.getByRole('button', { name: 'Open 0' }).closest('tr')).toHaveAttribute(
      'aria-rowindex',
      '2',
    );
    expect(document.querySelector('[data-virtual-spacer]')).toHaveAttribute('aria-hidden', 'true');
  });

  it('keeps the focused row rendered after it scrolls out of view', async () => {
    render(<Rows count={500} />);
    const first = screen.getByRole('button', { name: 'Open 0' });
    first.focus();
    fireEvent.focus(first);
    await act(async () => {
      window.scrollY = 10_000;
      window.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByRole('button', { name: 'Open 0' })).toBe(document.activeElement);
    expect(screen.getAllByRole('button', { name: /Open 2\d\d/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Open 1' })).not.toBeInTheDocument();
  });
});

describe('useVirtualRows · pinning and geometry', () => {
  it('keeps the pinned row rendered far outside the viewport', () => {
    render(<Rows count={500} pinned="k450" />);
    expect(screen.getByRole('button', { name: 'Open 450' }).closest('tr')).toHaveAttribute(
      'aria-rowindex',
      '452',
    );
    expect(screen.queryByRole('button', { name: 'Open 300' })).not.toBeInTheDocument();
  });

  it('spacers plus rendered rows add up to every row, with the body lower on the page', async () => {
    // The body starts 300 px down (scrollMargin); a ResizeObserver that reports at once.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = this.tagName === 'TBODY' ? 300 : 0;
      return {
        height: 40,
        width: 800,
        top,
        left: 0,
        right: 800,
        bottom: top + 40,
        x: 0,
        y: top,
        toJSON: () => ({}),
      };
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private cb: (entries: ResizeObserverEntry[]) => void) {}
        observe() {
          this.cb([]);
        }
        disconnect() {}
        unobserve() {}
      },
    );
    render(<Rows count={500} pinned="k450" />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const spacers = [
      ...document.querySelectorAll<HTMLTableCellElement>('[data-virtual-spacer] td'),
    ].map((td) => parseFloat(td.style.height));
    const rows = document.querySelectorAll('tbody tr[data-index]').length;
    expect(spacers.reduce((a, b) => a + b, 0) + rows * 40).toBe(500 * 40);
    // At scroll 0 the first rows are rendered and there is no top spacer.
    expect(screen.getByRole('button', { name: 'Open 0' })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
