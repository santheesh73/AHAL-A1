import { describe, expect, it } from 'vitest';

import { MILESTONE, computeImpact } from './index.js';

describe('@ahal/core-impact (placeholder until B2)', () => {
  it('throws not-implemented with its milestone', () => {
    expect(MILESTONE).toBe('B2');
    expect(() => computeImpact([])).toThrow(/milestone B2/);
  });
});
