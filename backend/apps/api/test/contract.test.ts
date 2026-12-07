// Contract harness: iterates the registry. Without the live dashboard (no OAuth client configured) every dashboard
// route exists and returns 501, or with API_SERVE_MOCKS a body that validates. The live handlers are replayed against
// every mock state in contract.live.int.test.ts (B7).
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { endpoints, fullPath, ProblemDetailsSchema, validateMock } from '@ahal/contracts';

import { mockStateFor } from '../src/mocks.js';
import { buildTestApp, SAMPLE_BODIES, SAMPLE_QUERIES, samplePath } from './helpers.js';

const dashboard = endpoints.filter((e) => e.mount === 'api');
const system = endpoints.filter((e) => e.mount === 'root');

const request = (app: FastifyInstance, e: (typeof endpoints)[number]) =>
  app.inject({
    method: e.method,
    url: samplePath(fullPath(e)) + (SAMPLE_QUERIES[e.id] ?? ''),
    ...(SAMPLE_BODIES[e.id] !== undefined ? { payload: SAMPLE_BODIES[e.id] as object } : {}),
  });

describe('registry routes without the live dashboard (default: 501)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildTestApp();
  });
  afterAll(() => app.close());

  it('registers every system endpoint', () => {
    for (const e of system)
      expect(app.hasRoute({ method: e.method, url: fullPath(e) }), e.id).toBe(true);
  });

  it.each(dashboard.map((e) => [e.id, e] as const))(
    '%s returns 501 not_implemented naming its milestone',
    async (_id, e) => {
      const res = await request(app, e);
      expect(res.statusCode).toBe(501);
      expect(res.headers['content-type']).toContain('application/problem+json');
      const body = ProblemDetailsSchema.parse(res.json());
      expect(body.code).toBe('not_implemented');
      expect(body.detail).toBe(`Planned for milestone ${e.milestone}`);
      expect(body.requestId).toBe(res.headers['x-request-id']);
    },
  );
});

describe('registry routes (API_SERVE_MOCKS=true)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildTestApp({ env: { API_SERVE_MOCKS: 'true' } });
  });
  afterAll(() => app.close());

  it.each(dashboard.map((e) => [e.id, e] as const))(
    '%s serves its mock and the body validates',
    async (_id, e) => {
      const res = await request(app, e);
      const state = mockStateFor(e)!;
      const body = res.body.length > 0 ? res.json<unknown>() : undefined;
      const result = validateMock(e, {
        status: res.statusCode,
        ...(body === undefined ? {} : { body }),
      });
      expect(result.ok ? [] : result.errors, `${e.id}/${state}`).toEqual([]);
      if (res.statusCode === 302) expect(res.headers.location).toBeTruthy();
    },
  );

  it('refuses to start with mocks in production', async () => {
    await expect(
      buildTestApp({ env: { API_SERVE_MOCKS: 'true', NODE_ENV: 'production' } }),
    ).rejects.toThrow(/API_SERVE_MOCKS/);
  });
});
