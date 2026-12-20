import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import backfilling from '../../../../../shared/contracts/mocks/E07/backfilling.json';
import defaults from '../../../../../shared/contracts/mocks/E07/default.json';
import { OverviewCards } from './OverviewCards';
import { UnresolvedRate } from './UnresolvedRate';

import type { RepoOverviewData } from '@/lib/types';
import { renderInRouter } from '@/test/render';

const full = defaults.body as unknown as RepoOverviewData;
const partial = backfilling.body as unknown as RepoOverviewData;

const card = (title: string) => within(screen.getByRole('heading', { name: title }).closest('[data-slot="card"]') as HTMLElement);

describe('OverviewCards', () => {
  it('shows every metric of the default fixture', async () => {
    await renderInRouter(<OverviewCards overview={full} repoId="repo_1" />);
    expect(card('Predictions').getByText('214')).toBeInTheDocument();
    for (const [band, n] of [['High', '16'], ['Medium', '47'], ['Low', '151']]) {
      const item = card('Predictions').getByText(band as string).closest('li')!;
      expect(item).toHaveTextContent(n as string);
    }
    expect(card('Dismissal rate').getByText('18%')).toBeInTheDocument();
    expect(card('Dismissal rate').getByText('Share of shown items marked wrong')).toBeInTheDocument();
    expect(card('CI minutes saved').getByText('30.7 h')).toBeInTheDocument();
    expect(card('CI minutes saved').getByText(/34% less than running all tests \(estimated\)/)).toBeInTheDocument();
    expect(card('Accuracy').getByText('64% recall@25')).toBeInTheDocument();
    expect(card('Accuracy').getByRole('button', { name: 'uncalibrated' })).toBeInTheDocument();
    expect(card('Accuracy').getByRole('link', { name: 'View accuracy' })).toHaveAttribute(
      'href',
      '/repos/repo_1/accuracy',
    );
  });

  it('drops "estimated" once selection is enforced, and hides the marker once calibrated', async () => {
    await renderInRouter(
      <OverviewCards
        overview={{
          ...full,
          ciMinutesSaved: { total: 90, percentVsRunAll: 0.5, enforced: true },
          accuracy: { ...full.accuracy, calibrated: true },
        }}
        repoId="repo_1"
      />,
    );
    expect(card('CI minutes saved').getByText('90 min')).toBeInTheDocument();
    expect(card('CI minutes saved').queryByText(/estimated/)).not.toBeInTheDocument();
    expect(card('Accuracy').queryByRole('button', { name: 'uncalibrated' })).not.toBeInTheDocument();
  });

  it('says why each null metric is missing, never 0 or NaN', async () => {
    const { container } = await renderInRouter(<OverviewCards overview={partial} repoId="repo_1" />);
    expect(card('Dismissal rate').getByText('Not enough data')).toBeInTheDocument();
    expect(card('CI minutes saved').getByText('No CI data yet')).toBeInTheDocument();
    expect(card('Accuracy').getByText('Backtest pending')).toBeInTheDocument();
    expect(card('Accuracy').queryByRole('button', { name: 'uncalibrated' })).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent('NaN');
    expect(card('Dismissal rate').queryByText(/%/)).not.toBeInTheDocument();
    expect(card('CI minutes saved').queryByText(/^\d[\d,.]* (min|h)$/)).not.toBeInTheDocument();
  });

  it('still shows a real zero as a zero', async () => {
    await renderInRouter(<OverviewCards overview={partial} repoId="repo_1" />);
    // backfilling fixture: high band is a real 0.
    expect(card('Predictions').getByText('High').closest('li')).toHaveTextContent('0');
    expect(card('Predictions').getByText('6')).toBeInTheDocument();
  });
});

describe('UnresolvedRate', () => {
  it('shows the rate with the explanation', async () => {
    await renderInRouter(<UnresolvedRate rate={0.09} />);
    expect(screen.getByText(/of call edges could not be resolved/)).toHaveTextContent('9%');
  });

  it('is still shown at 0%', async () => {
    await renderInRouter(<UnresolvedRate rate={0} />);
    expect(screen.getByText(/of call edges could not be resolved/)).toHaveTextContent('0%');
  });
});
