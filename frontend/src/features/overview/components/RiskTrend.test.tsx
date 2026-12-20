import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import defaults from '../../../../../shared/contracts/mocks/E07/default.json';
import { RiskTrend } from './RiskTrend';
import { formatWeek } from './riskTrend';

import type { RepoOverviewData } from '@/lib/types';
import { renderWithProviders } from '@/test/render';

const rows = (defaults.body as unknown as RepoOverviewData).riskTrend;

describe('formatWeek', () => {
  it('keeps the calendar day whatever the time zone', () => {
    expect(formatWeek('2026-11-02')).toBe('Nov 2');
    expect(formatWeek('2026-01-01')).toBe('Jan 1');
  });
  it('returns a malformed value unchanged instead of "Invalid Date"', () => {
    expect(formatWeek('soon')).toBe('soon');
  });
});

describe('RiskTrend', () => {
  it('loads the chart lazily as one labelled image', async () => {
    renderWithProviders(<RiskTrend rows={rows} />);
    expect(
      await screen.findByRole('img', { name: /Stacked bar chart of predictions per week by risk band, 4 weeks/ }),
    ).toBeInTheDocument();
  });

  it('toggles to a table with the same numbers, in API order, and back', async () => {
    const user = userEvent.setup();
    renderWithProviders(<RiskTrend rows={rows} />);
    await user.click(screen.getByRole('button', { name: 'View as table' }));
    const table = screen.getByRole('table', { name: 'Predictions per week by risk band' });
    const body = within(table).getAllByRole('row').slice(1);
    expect(body.map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual(
      rows.map((r) => [formatWeek(r.weekStart), String(r.low), String(r.medium), String(r.high), String(r.low + r.medium + r.high)]),
    );
    expect(screen.queryByRole('img', { name: /Stacked bar chart/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View as chart' }));
    expect(await screen.findByRole('img', { name: /Stacked bar chart/ })).toBeInTheDocument();
  });

  it('says so when there are no weeks yet', () => {
    renderWithProviders(<RiskTrend rows={[]} />);
    expect(screen.getByText('No weeks of data yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /View as/ })).not.toBeInTheDocument();
  });
});
