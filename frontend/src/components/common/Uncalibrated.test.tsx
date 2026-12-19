import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { Uncalibrated } from './Uncalibrated';

import { COPY } from '@/lib/labels';
import { renderWithProviders } from '@/test/render';


describe('Uncalibrated', () => {
  it('opens the standard tooltip from the keyboard', async () => {
    renderWithProviders(<Uncalibrated />);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'uncalibrated' })).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(COPY.uncalibratedTooltip);
  });
});
