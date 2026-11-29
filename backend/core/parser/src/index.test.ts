import { describe, expect, it } from 'vitest';

import { MILESTONE, parseFiles } from './index.js';

describe('@ahal/core-parser (placeholder until B2)', () => {
  it('throws not-implemented with its milestone', () => {
    expect(MILESTONE).toBe('B2');
    expect(() => parseFiles([])).toThrow(/milestone B2/);
  });
});
