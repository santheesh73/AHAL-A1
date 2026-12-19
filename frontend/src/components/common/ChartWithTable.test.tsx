import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ChartWithTable } from './ChartWithTable';

import { renderWithProviders } from '@/test/render';


describe('ChartWithTable', () => {
  it('toggles between chart and table', async () => {
    renderWithProviders(<ChartWithTable title="Recall" chart={<div>CHART</div>} table={<table><tbody><tr><td>ROW</td></tr></tbody></table>} />);
    expect(screen.getByText('CHART')).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'View as table' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(screen.getByText('ROW')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View as chart' })).toHaveAttribute('aria-pressed', 'true');
  });
});
