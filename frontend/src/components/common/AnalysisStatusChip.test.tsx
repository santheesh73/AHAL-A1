import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ANALYSIS_STATUSES } from '@ahal/contracts';

import { AnalysisStatusChip } from './AnalysisStatusChip';

import { ANALYSIS_STATUS_LABEL } from '@/lib/labels';
import { renderWithProviders } from '@/test/render';


describe('AnalysisStatusChip', () => {
  it.each(ANALYSIS_STATUSES)('renders %s with a text label', (status) => {
    renderWithProviders(<AnalysisStatusChip status={status} />);
    expect(screen.getByText(ANALYSIS_STATUS_LABEL[status])).toBeInTheDocument();
  });

  it('says Analysing… while running', () => {
    renderWithProviders(<AnalysisStatusChip status="running" />);
    expect(screen.getByText('Analysing…')).toBeInTheDocument();
  });
});
