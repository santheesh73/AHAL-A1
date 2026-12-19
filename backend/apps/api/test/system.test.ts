import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { HealthResponseSchema, ReadinessResponseSchema } from '@ahal/contracts';

import { isPrivateAddress } from '../src/routes/system.js';
import type { DashboardDeps } from '../src/routes/v1/types.js';
import { buildTestApp, testEnv } from './helpers.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('S02 /healthz', () => {
  it('returns ok', async () => {
    app = await buildTestApp();
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(HealthResponseSchema.parse(res.json())).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('S03 /readyz', () => {
  it('is ready when Postgres and Redis are up', async () => {
    app = await buildTestApp();
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(200);
    expect(ReadinessResponseSchema.parse(res.json())).toEqual({
      status: 'ready',
      checks: { postgres: 'ok', redis: 'ok' },
    });
  });

  it('returns 503 and marks the failing check', async () => {
    app = await buildTestApp({ redis: () => Promise.reject(new Error('ECONNREFUSED')) });
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'not_ready', checks: { postgres: 'ok', redis: 'fail' } });
    expect(res.headers['retry-after']).toBe('5');
  });

  it('treats a hanging check as failed', async () => {
    app = await buildTestApp({ postgres: () => new Promise(() => undefined) });
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ checks: { postgres: 'fail', redis: 'ok' } });
  });
});

describe('S04 /metrics', () => {
  it('serves Prometheus text to private networks', async () => {
    app = await buildTestApp();
    const res = await app.inject({ method: 'GET', url: '/metrics', remoteAddress: '10.1.2.3' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('ahal_http_request_duration_seconds');
  });

  it('returns 404 to the public internet unless the bearer token matches', async () => {
    app = await buildTestApp();
    const pub = await app.inject({ method: 'GET', url: '/metrics', remoteAddress: '203.0.113.7' });
    expect(pub.statusCode).toBe(404);
    expect(pub.headers['content-type']).toContain('application/problem+json');
    const wrong = await app.inject({
      method: 'GET',
      url: '/metrics',
      remoteAddress: '203.0.113.7',
      headers: { authorization: 'Bearer nope' },
    });
    expect(wrong.statusCode).toBe(404);
    const right = await app.inject({
      method: 'GET',
      url: '/metrics',
      remoteAddress: '203.0.113.7',
      headers: { authorization: `Bearer ${testEnv.METRICS_TOKEN}` },
    });
    expect(right.statusCode).toBe(200);
  });

  it('behind one trusted proxy hop (Fly), a spoofed X-Forwarded-For does not make a public client private', async () => {
    app = await buildTestApp({ env: { TRUST_PROXY: '1' } });
    // The edge proxy (a private address) appends the real client after whatever the client sent.
    const spoofed = await app.inject({
      method: 'GET',
      url: '/metrics',
      remoteAddress: 'fdaa:0:1::3',
      headers: { 'x-forwarded-for': '10.0.0.1, 203.0.113.7' },
    });
    expect(spoofed.statusCode).toBe(404);
    // Fly's metrics scraper reaches the machine directly over the private network (no forwarding header).
    const scraper = await app.inject({
      method: 'GET',
      url: '/metrics',
      remoteAddress: 'fdaa:0:1::9',
    });
    expect(scraper.statusCode).toBe(200);
  });

  it('classifies private addresses', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.5.4',
      '192.168.1.1',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ])
      expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '2001:4860::8888', 'garbage'])
      expect(isPrivateAddress(ip)).toBe(false);
  });
});

describe('docs', () => {
  it('serves the contract OpenAPI document in non-production', async () => {
    app = await buildTestApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json<{ openapi: string; paths: Record<string, unknown> }>();
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toContain('/repos');
    const ui = await app.inject({ method: 'GET', url: '/docs/' });
    expect(ui.statusCode).toBe(200);
  });

  it('refuses a seed user in production even past the config check', async () => {
    const dashboard = {
      seedUser: { login: 'dev', installationId: 'inst_01JD8Y3A1B2C' },
    } as unknown as DashboardDeps;
    await expect(buildTestApp({ env: { NODE_ENV: 'production' }, dashboard })).rejects.toThrow(
      /SEED_USER_GITHUB_LOGIN is refused in production/,
    );
  });

  it('is absent in production', async () => {
    app = await buildTestApp({ env: { NODE_ENV: 'production' } });
    expect((await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/docs/' })).statusCode).toBe(404);
  });
});
