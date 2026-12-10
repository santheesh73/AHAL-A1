// B9 security review: the route inventory. Every route the API serves is a contract endpoint (with its auth class), the
// CORS preflight, or a non-production docs route; any other route is refused at startup. The per-endpoint 401/403/404
// behaviour of each auth class is tested in contract.live.int.test.ts, webhooks.test.ts and system.test.ts.
import { describe, expect, it } from 'vitest';

import { endpoints, fastifyPath } from '@ahal/contracts';

import { assertRouteClassified } from '../src/app.js';
import { buildTestApp } from './helpers.js';

describe('route inventory', () => {
  it('production serves exactly the contract endpoints (and the CORS preflight)', async () => {
    const app = await buildTestApp({ env: { NODE_ENV: 'production' } });
    try {
      const served = new Set(app.routeInventory.filter((r) => !r.startsWith('HEAD ')));
      const contract = new Set(endpoints.map((e) => `${e.method} ${fastifyPath(e)}`));
      expect([...contract].filter((r) => !served.has(r))).toEqual([]);
      expect([...served].filter((r) => !contract.has(r))).toEqual(['OPTIONS *']);
    } finally {
      await app.close();
    }
  });

  it('refuses a route without a contract endpoint; allows the docs outside production', () => {
    expect(() => assertRouteClassified({ method: 'GET', url: '/internal/debug' })).toThrow(
      /auth is unclassified/,
    );
    expect(() =>
      assertRouteClassified({ method: 'GET', url: '/x', config: { rateLimit: false } }),
    ).toThrow(/auth is unclassified/);
    expect(() => assertRouteClassified({ method: 'GET', url: '/docs/static/x.js' })).not.toThrow();
    expect(() =>
      assertRouteClassified({
        method: 'GET',
        url: '/healthz',
        config: { endpoint: { id: 'S02' } },
      }),
    ).not.toThrow();
  });
});
