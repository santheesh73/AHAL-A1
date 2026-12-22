import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import mixed from '../../../../../shared/contracts/mocks/E08/mixed-status.json';
import { RiskCell } from './RiskCell';

import { TooltipProvider } from '@/components/ui/tooltip';
import type { Schemas } from '@/lib/types';

type Analysis = Schemas['PullRequestSummary']['latestAnalysis'];
const byStatus = (status: string) => mixed.body.data.find((p) => p.latestAnalysis?.status === status)!.latestAnalysis as Analysis;
const show = (a: Analysis) =>
  render(
    <TooltipProvider>
      <RiskCell analysis={a} />
    </TooltipProvider>,
  );

describe('RiskCell (S4 status rules)', () => {
  it('null → "Not analysed"', () => {
    show(null);
    expect(screen.getByText('Not analysed')).toBeInTheDocument();
  });
  it('queued and running show the status chip and no score', () => {
    show(byStatus('queued'));
    expect(screen.getByText('Queued')).toBeInTheDocument();
    expect(screen.queryByText(/\d/)).not.toBeInTheDocument();
  });
  it('running shows the status chip', () => {
    show(byStatus('running'));
    expect(screen.getByText('Analysing…')).toBeInTheDocument();
  });
  it('failed → "Analysis failed"', () => {
    show(byStatus('failed'));
    expect(screen.getByText('Analysis failed')).toBeInTheDocument();
  });
  it('partial → badge plus warning control', () => {
    const a = byStatus('partial');
    show(a);
    expect(screen.getByText(String(a!.score))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Partial analysis' })).toBeInTheDocument();
  });
  it('over_budget → badge plus "Over budget" chip', () => {
    const a = byStatus('over_budget');
    show(a);
    expect(screen.getByText(String(a!.score))).toBeInTheDocument();
    expect(screen.getByText('Over budget')).toBeInTheDocument();
  });
  it('completed → badge only', () => {
    const a = { ...byStatus('partial')!, status: 'completed' } as Analysis;
    show(a);
    expect(screen.getByText(String(a!.score))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Partial analysis' })).not.toBeInTheDocument();
  });
});
