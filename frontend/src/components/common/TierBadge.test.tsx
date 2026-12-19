import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { RepoTierSchema } from '@ahal/contracts';


import { TierBadge } from './TierBadge';

import { TIER_LABEL, TIER_TOOLTIP } from '@/lib/labels';
import { renderWithProviders } from '@/test/render';

describe('TierBadge', () => {
  it.each(RepoTierSchema.options)('%s has its label and tooltip', async (tier) => {
    renderWithProviders(<TierBadge tier={tier} />);
    const badge = screen.getByRole('button', { name: TIER_LABEL[tier] });
    await userEvent.hover(badge);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(TIER_TOOLTIP[tier]);
  });

  it('labels low history as Low history', () => {
    renderWithProviders(<TierBadge tier="low_history" />);
    expect(screen.getByText('Low history')).toBeInTheDocument();
  });
});
