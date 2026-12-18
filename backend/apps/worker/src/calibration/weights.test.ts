import { describe, expect, it, vi } from 'vitest';

import { cachedWeightsResolver } from './weights.js';

const W = {
  version: 'pooled-1',
  calibrated: true,
  intercept: -1,
  terms: {
    fan_in: 1,
    depth: 1,
    public_surface: 1,
    test_gap: 1,
    history: 1,
    uncertainty: 1,
    size: 1,
  },
};

describe('cachedWeightsResolver', () => {
  it('asks once per repository within the TTL, again after it', async () => {
    let t = 0;
    const lookup = vi.fn(() => Promise.resolve(W));
    const resolve = cachedWeightsResolver(lookup, { ttlMs: 1000, clock: () => t });
    expect(await resolve('acme/app')).toBe(W);
    expect(await resolve('ACME/app')).toBe(W);
    expect(lookup).toHaveBeenCalledTimes(1);
    t = 1000;
    await resolve('acme/app');
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed lookup', async () => {
    const lookup = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(null);
    const resolve = cachedWeightsResolver(lookup, { clock: () => 0 });
    await expect(resolve('acme/app')).rejects.toThrow('db down');
    expect(await resolve('acme/app')).toBeNull();
  });
});
