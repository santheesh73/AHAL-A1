// Active risk weights per repository (B10, ADR 0020): the repository's own published row, else the pooled row, else
// null (the indexer then scores with the hand-set v0 weights). Cached in-process so an analysis does not pay a query;
// a newly activated version is picked up within the TTL.
import type { ActiveWeights } from '@ahal/db';

export const WEIGHTS_CACHE_TTL_MS = 5 * 60_000;

export type WeightsResolver = (repoFullName: string) => Promise<ActiveWeights | null>;

export function cachedWeightsResolver(
  lookup: WeightsResolver,
  options: { ttlMs?: number; clock?: () => number } = {},
): WeightsResolver {
  const ttl = options.ttlMs ?? WEIGHTS_CACHE_TTL_MS;
  const clock = options.clock ?? (() => Date.now());
  const cache = new Map<string, { at: number; value: Promise<ActiveWeights | null> }>();
  return (repoFullName) => {
    const key = repoFullName.toLowerCase();
    const hit = cache.get(key);
    if (hit && clock() - hit.at < ttl) return hit.value;
    const value = lookup(repoFullName);
    cache.set(key, { at: clock(), value });
    // A failed lookup is not cached: the next analysis asks again (unless a newer lookup replaced it already).
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  };
}
