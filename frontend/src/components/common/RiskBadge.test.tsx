import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RiskBadge } from './RiskBadge';

import { renderWithProviders } from '@/test/render';


describe('RiskBadge', () => {
  it('shows band word and score, never colour alone', () => {
    renderWithProviders(<RiskBadge score={72} band="high" calibrated />);
    expect(screen.getByText('High')).toBeInTheDocument();
    expect(screen.getByText('72')).toBeInTheDocument();
    expect(screen.queryByText('uncalibrated')).not.toBeInTheDocument();
  });

  it('marks uncalibrated scores', () => {
    renderWithProviders(<RiskBadge score={18} band="low" calibrated={false} size="lg" />);
    expect(screen.getByRole('button', { name: 'uncalibrated' })).toBeInTheDocument();
  });

  it('renders a dash for a null score', () => {
    renderWithProviders(<RiskBadge score={null} band={null} />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
