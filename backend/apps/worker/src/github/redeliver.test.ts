import { describe, expect, it } from 'vitest';

import { createLogger } from '@ahal/observability';
import type { Redis } from '@ahal/queues';

import { REDELIVERY_LOCK, sweepOnce } from './redeliver.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');

/** Just enough of ioredis for SET NX PX. */
function fakeRedis() {
  const keys = new Map<string, string>();
  return {
    keys,
    set: (key: string, value: string, ..._args: unknown[]) => {
      if (keys.has(key)) return Promise.resolve(null);
      keys.set(key, value);
      return Promise.resolve('OK');
    },
  } as unknown as Redis & { keys: Map<string, string> };
}

describe('redelivery sweep', () => {
  it('redelivers failed deliveries once per interval across workers', async () => {
    const posts: string[] = [];
    const client = {
      appPage: <T>() =>
        Promise.resolve({
          body: [
            {
              id: 5,
              guid: 'g',
              delivered_at: new Date(NOW - 60_000).toISOString(),
              redelivery: false,
              status_code: 503,
              event: 'installation',
            },
          ] as T,
          next: null,
        }),
      appRequest: <T>(_m: string, path: string) => {
        posts.push(path);
        return Promise.resolve(null as T);
      },
    };
    const redis = fakeRedis();
    const logger = createLogger({ name: 'test', level: 'silent' });
    expect(await sweepOnce({ client, redis, logger, now: () => NOW })).toEqual([5]);
    // A second worker in the same interval does nothing.
    expect(await sweepOnce({ client, redis, logger, now: () => NOW })).toBeNull();
    expect(posts).toEqual(['/app/hook/deliveries/5/attempts']);
    expect(redis.keys.has(REDELIVERY_LOCK)).toBe(true);
  });
});
