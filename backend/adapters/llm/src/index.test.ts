import { describe, expect, it } from 'vitest';

import * as llm from './index.js';

describe('@ahal/llm', () => {
  it('exports the gate and the verifier', () => {
    expect(typeof llm.createLlmGate).toBe('function');
    expect(typeof llm.verifySummaryAgainstGraph).toBe('function');
  });
});
