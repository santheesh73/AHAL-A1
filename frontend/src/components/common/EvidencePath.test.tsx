import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { EvidencePath } from './EvidencePath';

import type { Schemas } from '@/lib/types';
import { renderWithProviders } from '@/test/render';


const ref = (file: string, line: number) => ({
  symbol: `${file}#x`,
  file,
  line,
  url: `https://github.com/o/r/blob/abc/${file}#L${line}`,
});

const evidence: Schemas['Evidence'][] = [
  { edgeKind: 'call', resolution: 'SEMANTIC', from: ref('src/a.ts', 3), to: ref('src/b.ts', 9) },
  { edgeKind: 'import', resolution: 'UNRESOLVED', from: ref('src/b.ts', 9), to: ref('src/c.ts', 1) },
  {
    edgeKind: 'cochange',
    resolution: null,
    from: ref('src/c.ts', 1),
    to: ref('src/d.ts', 1),
    cochange: { support: 34, confidence: 0.81 },
  },
];

describe('EvidencePath', () => {
  it('renders the chain with edge labels, resolution and co-change stats', () => {
    renderWithProviders(<EvidencePath evidence={evidence} />);
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.textContent?.replace(' (opens in a new tab)', ''))).toEqual([
      'src/a.ts:3',
      'src/b.ts:9',
      'src/c.ts:1',
      'src/d.ts:1',
    ]);
    expect(screen.getByText('calls')).toBeInTheDocument();
    expect(screen.getByText('UNRESOLVED').className).toContain('text-unresolved');
    expect(screen.getByText('changed together in 34 commits, 81% of the time')).toBeInTheDocument();
  });

  it('says a changed symbol has no path', () => {
    renderWithProviders(<EvidencePath evidence={[]} />);
    expect(screen.getByText('Changed in this pull request.')).toBeInTheDocument();
  });
});
