import { describe, expect, it } from 'vitest';

import { pickRedeliveries, redeliverFailed, type HookDelivery } from './deliveries.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const d = (id: number, guid: string, minutesAgo: number, status: number): HookDelivery => ({
  id,
  guid,
  delivered_at: at(minutesAgo),
  redelivery: false,
  status_code: status,
  event: 'pull_request',
});
const policy = { now: NOW, lookbackMs: 6 * 3600_000, maxAttempts: 3 };

describe('webhook redelivery sweep', () => {
  it('redelivers events whose every attempt failed server-side, once per event', () => {
    const picked = pickRedeliveries(
      [
        d(1, 'ok', 10, 202),
        d(2, 'down', 10, 503), // queue down → redeliver the latest attempt
        d(3, 'down', 5, 0), // GitHub got no answer
        d(4, 'fixed', 20, 503),
        d(5, 'fixed', 15, 202), // already redelivered successfully
        d(6, 'bad', 10, 400), // malformed payload: final
        d(7, 'sig', 10, 401), // bad signature: final
        d(8, 'old', 7 * 60, 503), // outside the lookback
        d(9, 'tried', 30, 503),
        d(10, 'tried', 20, 503),
        d(11, 'tried', 10, 503), // 3 attempts: give up
        d(12, 'dup', 10, 200), // a duplicate answer is a success
      ],
      policy,
    );
    expect(picked).toEqual([3]);
  });

  it('lists pages back to twice the lookback and asks GitHub to redeliver', async () => {
    const pages: Record<string, { body: HookDelivery[]; next: string | null }> = {
      '/app/hook/deliveries?per_page=100': { body: [d(20, 'a', 1, 503)], next: '/p2' },
      '/p2': { body: [d(19, 'b', 13 * 60, 503)], next: '/p3' },
      '/p3': { body: [d(18, 'c', 14 * 60, 503)], next: null },
    };
    const posts: string[] = [];
    const ids = await redeliverFailed(
      {
        appPage: <T>(path: string) =>
          Promise.resolve(pages[path] as { body: T; next: string | null }),
        appRequest: <T>(_m: string, path: string) => {
          posts.push(path);
          return Promise.resolve(null as T);
        },
      },
      policy,
    );
    expect(ids).toEqual([20]);
    expect(posts).toEqual(['/app/hook/deliveries/20/attempts']);
  });
});
