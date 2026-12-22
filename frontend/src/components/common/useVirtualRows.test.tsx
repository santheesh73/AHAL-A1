import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useVirtualRows, VIRTUALIZE_ABOVE } from './useVirtualRows';

function Rows({ count }: { count: number }) {
  const v = useVirtualRows({ count, columns: 2, estimateSize: 40 });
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
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        height: 40,
        width: 800,
        top: 0,
        left: 0,
        right: 800,
        bottom: 40,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
  );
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
