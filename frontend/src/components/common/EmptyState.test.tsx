import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { EmptyState } from './EmptyState';

import { renderWithProviders } from '@/test/render';


describe('EmptyState', () => {
  it('renders title, sentence and action', () => {
    renderWithProviders(
      <EmptyState title="No repositories yet" description="Add one." action={<button type="button">Install</button>} />,
    );
    expect(screen.getByRole('heading', { name: 'No repositories yet' })).toBeInTheDocument();
    expect(screen.getByText('Add one.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install' })).toBeInTheDocument();
  });
});
