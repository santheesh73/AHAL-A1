import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ShortSha } from './ShortSha';

import { renderWithProviders } from '@/test/render';


describe('ShortSha', () => {
  it('shows 7 characters and copies the full SHA', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    renderWithProviders(<ShortSha sha="9f2c4e1aa0b3c4d5" />);
    await user.click(screen.getByRole('button', { name: /9f2c4e1/ }));
    expect(writeText).toHaveBeenCalledWith('9f2c4e1aa0b3c4d5');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });
});
