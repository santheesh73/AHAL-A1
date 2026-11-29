import { describe, expect, it } from 'vitest';

import { isNotImplementedError, NotImplementedError } from './index.js';

describe('NotImplementedError', () => {
  it('names the milestone', () => {
    const e = new NotImplementedError('B3', 'mineCoChange');
    expect(e.message).toBe('mineCoChange: not implemented yet (planned for milestone B3)');
    expect(e.milestone).toBe('B3');
    expect(isNotImplementedError(e)).toBe(true);
    expect(isNotImplementedError(new Error('x'))).toBe(false);
  });
});
