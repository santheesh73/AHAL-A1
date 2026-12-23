import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { endpoints, ProblemDetailsSchema } from '@ahal/contracts';

import { buildTestApp, SAMPLE_BODIES, samplePath } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

describe('problem+json error handling', () => {
  it('maps body validation failures to 422 validation_failed with errors[]', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/repos/repo_01JD8Y6Q3W/settings',
      payload: { commentThreshold: 101 },
    });
    expect(res.statusCode).toBe(422);
    const body = ProblemDetailsSchema.parse(res.json());
    expect(body.code).toBe('validation_failed');
    expect(body.errors?.[0]?.path).toBe('commentThreshold');
  });

  it('rejects unknown fields with 422', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/repos/repo_01JD8Y6Q3W/settings',
      payload: { usage: {} },
    });
    expect(res.statusCode).toBe(422);
  });

  it('maps query validation to 422 (E11 bad depth)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/predictions/pred_01JDA1P9Q8/graph?depth=9',
    });
    expect(res.statusCode).toBe(422);
  });

  it('answers a malformed ID in the path like an unknown one: 404, on every endpoint that takes one', async () => {
    const withParams = endpoints.filter((e) => e.mount === 'api' && e.path.includes('{'));
    expect(withParams.map((e) => e.id)).toEqual(
      ['06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16'].map((n) => `E${n}`),
    );
    for (const e of withParams) {
      // Each parameter malformed in turn, the others (and the body) valid.
      for (const [, name] of e.path.matchAll(/\{(\w+)\}/g)) {
        const url = `/api/v1${samplePath(e.path.replace(`{${name}}`, 'abc'))}`;
        const body = SAMPLE_BODIES[e.id];
        const res = await app.inject({
          method: e.method,
          url,
          ...(body ? { payload: body } : {}),
        });
        expect(res.statusCode, `${e.id} ${url}`).toBe(404);
        const problem = ProblemDetailsSchema.parse(res.json());
        expect(problem).toMatchObject({
          code: 'not_found',
          detail: 'The requested resource does not exist.',
        });
        expect(problem.errors).toBeUndefined();
      }
    }
  });

  it('answers a path no ID can have (broken escape, over-long) with the same problem', async () => {
    for (const id of ['%zz', `repo_${'0'.repeat(200)}`]) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/repos/${id}` });
      expect(res.statusCode, id).toBe(404);
      expect(ProblemDetailsSchema.parse(res.json())).toMatchObject({ code: 'not_found' });
      expect(res.headers['x-request-id']).toBeDefined();
    }
  });

  it('sends a failed sign-in back to the login page with our code only (Contract.md §6)', async () => {
    for (const [url, code] of [
      ['/api/v1/auth/github/login?returnTo=https://evil.example', 'bad_request'],
      ['/api/v1/auth/github/callback', 'bad_request'],
      ['/api/v1/auth/github/callback?state=s&error=', 'bad_request'],
    ] as const) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(302);
      expect(res.headers.location).toBe(`http://localhost:5173/login?error=${code}`);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('maps malformed JSON to 400 bad_request', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/predictions/pred_01JDA1P9Q8/items/item_01JDA1PA01/dismissals',
      headers: { 'content-type': 'application/json' },
      payload: '{"reason":',
    });
    expect(res.statusCode).toBe(400);
    expect(ProblemDetailsSchema.parse(res.json()).code).toBe('bad_request');
  });

  it('returns 404 not_found for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/nope?x=1' });
    expect(res.statusCode).toBe(404);
    expect(ProblemDetailsSchema.parse(res.json())).toMatchObject({
      code: 'not_found',
      instance: '/api/v1/nope',
    });
  });

  it('never leaks stack traces', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/repos' });
    expect(res.body).not.toMatch(/at .*\.ts:\d+/);
  });
});

describe('request ID, CORS, security headers, rate limit', () => {
  it('echoes a client UUID X-Request-Id and replaces invalid ones', async () => {
    const id = '6f1c2a9e-2b8f-4c1e-9d0a-3c5b7e8f1a20';
    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': id },
    });
    expect(res.headers['x-request-id']).toBe(id);
    const bad = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'nope' },
    });
    expect(bad.headers['x-request-id']).not.toBe('nope');
  });

  it('allows only WEB_ORIGIN, with credentials', async () => {
    const ok = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/repos',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET' },
    });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const evil = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/repos',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
    });
    // The allowed origin is fixed, so a foreign origin never gets itself echoed back (the browser blocks it).
    expect(evil.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });

  it('sends helmet security headers and RateLimit headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/repos' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['ratelimit-limit']).toBe('600');
  });

  it('limits sign-in to 20 requests per minute per IP and never caches errors (ADR 0022)', async () => {
    const limited = await buildTestApp();
    try {
      const hit = (remoteAddress: string) =>
        limited.inject({ url: '/api/v1/auth/github/login?returnTo=/', remoteAddress });
      for (let i = 0; i < 20; i++) expect((await hit('198.51.100.7')).statusCode).toBe(501);
      const last = await hit('198.51.100.7');
      expect(last.statusCode).toBe(302);
      expect(last.headers.location).toBe('http://localhost:5173/login?error=rate_limited');
      expect(last.headers['cache-control']).toBe('no-store');
      expect((await hit('198.51.100.8')).statusCode).toBe(501);
    } finally {
      await limited.close();
    }
  });

  it('returns 429 rate_limited after 600 requests per minute per client', async () => {
    const limited = await buildTestApp();
    try {
      const hit = () =>
        limited.inject({ method: 'GET', url: '/api/v1/me', remoteAddress: '198.51.100.9' });
      for (let i = 0; i < 600; i++) expect((await hit()).statusCode).toBe(501);
      const last = await hit();
      expect(last.statusCode).toBe(429);
      expect(ProblemDetailsSchema.parse(last.json()).code).toBe('rate_limited');
      expect(last.headers['retry-after']).toBeDefined();
      // A made-up (unsigned) session cookie does not buy a fresh bucket: still limited by IP.
      const forged = await limited.inject({
        method: 'GET',
        url: '/api/v1/me',
        remoteAddress: '198.51.100.9',
        headers: { cookie: 'ahal_session=made-up-value' },
      });
      expect(forged.statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
