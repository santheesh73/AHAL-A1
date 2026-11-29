import { describe, expect, it } from 'vitest';

import {
  generateLargeGraph,
  mulberry32,
  renderGraphFixtures,
  SEED,
  truncateGraph,
} from '../scripts/gen-graph-fixtures.js';
import { GraphResponseSchema } from '../src/index.js';

describe('gen-graph-fixtures', () => {
  it('is deterministic for a fixed seed', () => {
    expect(renderGraphFixtures()).toEqual(renderGraphFixtures());
    expect(mulberry32(1)()).toBe(mulberry32(1)());
  });

  it('produces a different graph for a different seed', () => {
    expect(generateLargeGraph(SEED + 1)).not.toEqual(generateLargeGraph(SEED));
  });

  it('produces schema-valid large and truncated graphs', () => {
    const large = generateLargeGraph();
    expect(GraphResponseSchema.safeParse(large).success).toBe(true);
    const t = truncateGraph(large, 50);
    expect(GraphResponseSchema.safeParse(t).success).toBe(true);
    expect(t.nodes).toHaveLength(50);
  });
});
