import { describe, expect, it } from 'vitest';

import { MILESTONE, MAX_TRAVERSAL_DEPTH, reverseTraverse } from './index.js';

describe('@ahal/core-graph (placeholder until B2)', () => {
  it('throws not-implemented with its milestone', () => {
    expect(MILESTONE).toBe('B2');
    expect(() =>
      reverseTraverse({ commitSha: 'a', baseSnapshotId: null, symbols: new Map(), edges: [] }, []),
    ).toThrow(/milestone B2/);
  });
  it('rejects depths outside 1–6', () => {
    const g = { commitSha: 'a', baseSnapshotId: null, symbols: new Map(), edges: [] };
    expect(() => reverseTraverse(g, [], 7)).toThrow(RangeError);
    expect(MAX_TRAVERSAL_DEPTH).toBe(6);
  });
});
