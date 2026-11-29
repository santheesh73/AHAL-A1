import { describe, expect, it } from 'vitest';

import type { GraphResponse, PredictionReport } from '@ahal/contracts';

import { verifySummaryAgainstGraph } from './index.js';

describe('@ahal/llm', () => {
  it('verifier is a B10 stub', () => {
    expect(() =>
      verifySummaryAgainstGraph('text', {} as PredictionReport, {} as GraphResponse),
    ).toThrow(/B10/);
  });
});
