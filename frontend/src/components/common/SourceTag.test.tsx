import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';


import { SourceTag } from './SourceTag';
import { IMPACT_SOURCES_FOR_TEST } from './testData';

import { renderWithProviders } from '@/test/render';

describe('SourceTag', () => {
  it.each(IMPACT_SOURCES_FOR_TEST)('renders %s', (source) => {
    renderWithProviders(<SourceTag source={source} />);
    expect(screen.getByRole('button', { name: source })).toBeInTheDocument();
  });
});
