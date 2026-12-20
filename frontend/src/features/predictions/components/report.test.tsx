import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import high from '../../../../../shared/contracts/mocks/E10/high.json';
import over from '../../../../../shared/contracts/mocks/E10/over-budget.json';
import partial from '../../../../../shared/contracts/mocks/E10/partial.json';
import withSummary from '../../../../../shared/contracts/mocks/E10/with-summary.json';
import zero from '../../../../../shared/contracts/mocks/E10/zero-unresolved.json';
import { AffectedTable } from './AffectedTable';
import { RiskPanel } from './RiskPanel';
import { SummaryCard } from './SummaryCard';
import { TestGapsPanel } from './TestGapsPanel';
import { TestsPanel } from './TestsPanel';
import { UnresolvedPanel } from './UnresolvedPanel';
import { WarningsBanner } from './WarningsBanner';

import { TooltipProvider } from '@/components/ui/tooltip';
import { RISK_TERM_LABEL } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';
import { testQueryClient } from '@/test/render';

const asReport = (b: unknown) => b as PredictionReportData;
const wrap = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider client={testQueryClient()}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );

describe('RiskPanel', () => {
  it('lists all seven terms in API order with points and explanations', () => {
    const risk = asReport(high.body).risk;
    wrap(<RiskPanel risk={risk} />);
    const items = within(screen.getByRole('list', { name: 'Risk terms' })).getAllByRole('listitem');
    expect(items).toHaveLength(7);
    expect(items.map((li) => li.querySelector('span')?.textContent)).toEqual(
      risk.terms.map((t) => RISK_TERM_LABEL[t.name]),
    );
    risk.terms.forEach((t, i) => {
      expect(within(items[i]!).getByText(`${t.contribution} pts`)).toBeInTheDocument();
      expect(within(items[i]!).getByText(t.explanation)).toBeInTheDocument();
    });
  });

  it('says "uncalibrated" with the weights version when calibrated is false', () => {
    const risk = { ...asReport(high.body).risk, calibrated: false };
    wrap(<RiskPanel risk={risk} />);
    expect(screen.getByText('uncalibrated')).toBeInTheDocument();
    expect(screen.getByText(`Starting weights ${risk.weightsVersion}`)).toBeInTheDocument();
  });

  it('shows no uncalibrated marker when calibrated', () => {
    wrap(<RiskPanel risk={{ ...asReport(high.body).risk, calibrated: true }} />);
    expect(screen.queryByText('uncalibrated')).not.toBeInTheDocument();
    expect(screen.queryByText(/Starting weights/)).not.toBeInTheDocument();
  });

  it('keeps a zero-contribution term visible and muted', () => {
    const risk = asReport(high.body).risk;
    const terms = risk.terms.map((t, i) => (i === 0 ? { ...t, contribution: 0 } : t));
    wrap(<RiskPanel risk={{ ...risk, terms }} />);
    const first = within(screen.getByRole('list', { name: 'Risk terms' })).getAllByRole('listitem')[0]!;
    expect(within(first).getByText('0 pts')).toBeInTheDocument();
    expect(first.className).toContain('text-muted-foreground');
  });
});

describe('WarningsBanner', () => {
  it('renders one line per warning', () => {
    wrap(<WarningsBanner report={asReport(partial.body)} />);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Partial analysis: some code could not be analysed.',
      ...partial.body.warnings.map((w) => w.message),
    ]);
  });
  it('renders nothing for a clean completed report', () => {
    const { container } = wrap(<WarningsBanner report={asReport(high.body)} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('states over-budget first, then its warning', () => {
    wrap(<WarningsBanner report={asReport(over.body)} />);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Over budget: the score uses code structure only.',
      over.body.warnings[0]!.message,
    ]);
  });
  it('states a partial status even with no warnings', () => {
    wrap(<WarningsBanner report={{ ...asReport(partial.body), warnings: [] }} />);
    expect(screen.getByText('Partial analysis: some code could not be analysed.')).toBeInTheDocument();
  });
});

describe('SummaryCard', () => {
  it('shows the text and the fixed provenance line when present', () => {
    wrap(<SummaryCard summary={asReport(withSummary.body).summary} />);
    expect(screen.getByText(withSummary.body.summary.text)).toBeInTheDocument();
    expect(
      screen.getByText('Generated from computed results and checked against the code graph.'),
    ).toBeInTheDocument();
  });
  it('renders nothing when null', () => {
    const { container } = wrap(<SummaryCard summary={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('AffectedTable', () => {
  it('keeps rank order and marks public and changed items', () => {
    const report = asReport(high.body);
    wrap(<AffectedTable report={report} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0]?.textContent)).toEqual(
      report.items.map((i) => String(i.rank)),
    );
    expect(screen.getAllByText('Public').length).toBe(report.items.filter((i) => i.isPublicSurface).length);
  });

  it('expands evidence by keyboard and collapses again', async () => {
    const report = asReport(high.body);
    wrap(<AffectedTable report={report} />);
    const user = userEvent.setup();
    const toggle = screen.getAllByRole('button', { name: /Show evidence for/ })[0]!;
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('list', { name: 'Evidence path' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Hide evidence for/ })).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('list', { name: 'Evidence path' })).not.toBeInTheDocument();
  });

  it('shows "Marked wrong · reason" with Undo for a dismissed item', () => {
    const report = asReport(high.body);
    const items = report.items.map((it, i) =>
      i === 0 ? { ...it, dismissed: { dismissalId: 'dis_01JDA1PB01', reason: 'test_only' as const } } : it,
    );
    wrap(<AffectedTable report={{ ...report, items }} />);
    expect(screen.getByText(/Marked wrong · Test-only change/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Undo/ })).toBeInTheDocument();
  });

  it('shows no footer when every item is listed', () => {
    const report = asReport(high.body);
    expect(report.itemsTotal).toBe(report.items.length);
    wrap(<AffectedTable report={report} />);
    expect(screen.queryByText(/Showing top/)).not.toBeInTheDocument();
  });
});

describe('TestsPanel', () => {
  it('copies the exact command and announces "Copied"', async () => {
    const tests = asReport(high.body).tests;
    wrap(<TestsPanel tests={tests} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Copy command/ }));
    expect(await navigator.clipboard.readText()).toBe(tests.command);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('shows the stats, the narrowing badge and the via tags', () => {
    const tests = asReport(high.body).tests;
    wrap(<TestsPanel tests={tests} />);
    expect(screen.getByText(`${tests.selectedCount}`)).toBeInTheDocument();
    expect(screen.getByText('~11.5 min saved')).toBeInTheDocument();
    expect(screen.getByText('Narrowed within Turborepo affected set')).toBeInTheDocument();
    expect(screen.getAllByText('both').length).toBeGreaterThan(0);
  });

  it('does not invent a time saving when it is null', () => {
    wrap(<TestsPanel tests={asReport(over.body).tests} />);
    expect(screen.getByText('Time saved not estimated')).toBeInTheDocument();
    expect(screen.queryByText(/min saved/)).not.toBeInTheDocument();
  });
});

describe('TestGapsPanel', () => {
  it('lists each gap with its file link', () => {
    const gaps = asReport(high.body).testGaps;
    wrap(<TestGapsPanel gaps={gaps} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(gaps.length);
    expect(screen.getByRole('link', { name: new RegExp(`${gaps[0]!.ref.file}:${gaps[0]!.ref.line}`) })).toHaveAttribute(
      'href',
      gaps[0]!.ref.url,
    );
  });
  it('says every changed symbol is covered when there are none', () => {
    wrap(<TestGapsPanel gaps={[]} />);
    expect(screen.getByText('Every changed symbol is reached by at least one test.')).toBeInTheDocument();
  });
});

describe('UnresolvedPanel', () => {
  it('shows only non-zero reasons in API key order, plus samples', () => {
    const u = asReport(high.body).unresolved;
    wrap(<UnresolvedPanel unresolved={u} />);
    const list = within(screen.getByRole('list', { name: 'Unresolved calls by reason' }));
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Dynamic import1', 'Computed call2']);
    expect(screen.getByRole('list', { name: 'Sample unresolved calls' })).toBeInTheDocument();
  });
  it('count 0 still explains and says everything resolved', () => {
    wrap(<UnresolvedPanel unresolved={asReport(zero.body).unresolved} />);
    expect(screen.getByText('AHAL resolved every call in this change.')).toBeInTheDocument();
    expect(screen.getByText(/couldn't trace from the code alone/)).toBeInTheDocument();
  });
});
