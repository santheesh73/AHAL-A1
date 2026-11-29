import { describe, expect, it } from 'vitest';

import { MILESTONE, scoreRisk, selectTests } from './index.js';

describe('@ahal/core-risk (placeholder until B4)', () => {
  it('throws not-implemented with its milestone', () => {
    expect(MILESTONE).toBe('B4');
    expect(() =>
      scoreRisk(
        {
          fanIn: 0,
          depth: 0,
          publicSurface: 0,
          testGap: 0,
          history: 0,
          unresolved: 0,
          linesChanged: 0,
        },
        {} as never,
        'v0',
      ),
    ).toThrow(/milestone B4/);
  });
  it('stubs test selection', () => {
    expect(() => selectTests([])).toThrow(/B4/);
  });
});
