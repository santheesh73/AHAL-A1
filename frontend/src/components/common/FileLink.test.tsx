import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FileLink } from './FileLink';

import { renderWithProviders } from '@/test/render';


describe('FileLink', () => {
  it('links file:line to GitHub in a new tab and truncates from the left', () => {
    const url = 'https://github.com/o/r/blob/9f2c4e1/src/a/very/long/path/invoice.ts#L88';
    renderWithProviders(<FileLink target={{ file: 'src/a/very/long/path/invoice.ts', line: 88, url }} />);
    const link = screen.getByRole('link', { name: /src\/a\/very\/long\/path\/invoice\.ts:88/ });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(link.className).toContain('[direction:rtl]');
    expect(link).toHaveAccessibleName(/opens in a new tab/);
  });

  it('is plain text when the URL is not https', () => {
    renderWithProviders(<FileLink target={{ file: 'src/a.ts', line: 1, url: 'javascript:alert(1)' }} />);
    expect(screen.getByText('src/a.ts:1')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
