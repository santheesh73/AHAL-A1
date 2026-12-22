import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RelativeTime } from './RelativeTime';

import { renderWithProviders } from '@/test/render';


describe('RelativeTime', () => {
  it('shows relative time with the absolute time in title', () => {
    renderWithProviders(
      <RelativeTime iso="2026-12-01T11:55:00Z" now={new Date('2026-12-01T12:00:00Z')} />,
    );
    const time = screen.getByText('5 min ago');
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('dateTime', '2026-12-01T11:55:00Z');
    expect(time.getAttribute('title')).toMatch(/2026/);
  });

  it('renders a dash for null', () => {
    renderWithProviders(<RelativeTime iso={null} />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
