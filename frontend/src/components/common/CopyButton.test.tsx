import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CopyButton } from './CopyButton';

import { renderWithProviders } from '@/test/render';


describe('CopyButton', () => {
  afterEach(() => vi.useRealTimers());

  it('copies the exact text and announces Copied for 2 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    renderWithProviders(<CopyButton text="pnpm vitest run a.test.ts" />);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('pnpm vitest run a.test.ts');
    const label = await screen.findByText('Copied');
    expect(label).toHaveAttribute('aria-live', 'polite');
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.getByText('Copy')).toBeInTheDocument();
  });
});
