import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ScoreMeter } from './ScoreMeter';

import { renderWithProviders } from '@/test/render';


describe('ScoreMeter', () => {
  it('fills to the score and marks the 30 and 65 thresholds', () => {
    const { container } = renderWithProviders(<ScoreMeter score={72} band="high" />);
    const meter = screen.getByRole('meter', { name: 'Risk score' });
    expect(meter).toHaveAttribute('aria-valuenow', '72');
    expect(meter).toHaveAttribute('aria-valuetext', '72 out of 100, High risk');
    const marks = [...container.querySelectorAll('[data-threshold]')].map((m) => m.getAttribute('data-threshold'));
    expect(marks).toEqual(['30', '65']);
    expect(screen.getByText('72 High')).toBeInTheDocument();
  });

  it('clamps out-of-range scores', () => {
    renderWithProviders(<ScoreMeter score={140} band="high" />);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '100');
  });
});
