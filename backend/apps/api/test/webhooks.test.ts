import { sign } from '@octokit/webhooks-methods';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isHandledEvent } from '../src/routes/webhooks.js';
import { buildTestApp, WEBHOOK_SECRET } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

async function deliver(
  event: string,
  payload: object,
  options: { secret?: string; signature?: string; delivery?: string | null } = {},
) {
  const body = JSON.stringify(payload);
  const signature = options.signature ?? (await sign(options.secret ?? WEBHOOK_SECRET, body));
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-github-event': event,
    'x-hub-signature-256': signature,
  };
  if (options.delivery !== null)
    headers['x-github-delivery'] = options.delivery ?? 'd1b2c3d4-0000-4000-8000-000000000001';
  return app.inject({ method: 'POST', url: '/webhooks/github', headers, payload: body });
}

describe('S01 POST /webhooks/github', () => {
  it('accepts a correctly signed handled event with 202', async () => {
    const res = await deliver('pull_request', { action: 'synchronize', number: 482 });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({
      accepted: true,
      deliveryId: 'd1b2c3d4-0000-4000-8000-000000000001',
    });
  });

  it('rejects a wrong signature with 401 invalid_signature', async () => {
    const res = await deliver('pull_request', { action: 'opened' }, { secret: 'wrong-secret' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({ code: 'invalid_signature', status: 401 });
  });

  it('rejects a missing signature with 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/github',
      headers: { 'content-type': 'application/json', 'x-github-event': 'push' },
      payload: '{}',
    });
    expect(res.statusCode).toBe(401);
  });

  it('ignores unhandled events and actions with 204', async () => {
    expect((await deliver('star', { action: 'created' })).statusCode).toBe(204);
    expect((await deliver('pull_request', { action: 'labeled' })).statusCode).toBe(204);
    expect(
      (await deliver('push', { ref: 'refs/heads/feature', repository: { default_branch: 'main' } }))
        .statusCode,
    ).toBe(204);
  });

  it('requires the delivery header (400)', async () => {
    const res = await deliver('pull_request', { action: 'opened' }, { delivery: null });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'bad_request' });
  });

  it('is not rate limited by the dashboard limiter', async () => {
    const res = await deliver('push', {
      ref: 'refs/heads/main',
      repository: { default_branch: 'main' },
    });
    expect(res.statusCode).toBe(202);
    expect(res.headers['ratelimit-limit']).toBeUndefined();
  });
});

describe('isHandledEvent', () => {
  it('follows Contract.md §14', () => {
    expect(isHandledEvent('installation', { action: 'created' })).toBe(true);
    expect(isHandledEvent('installation', { action: 'new_permissions_accepted' })).toBe(false);
    expect(isHandledEvent('workflow_run', { action: 'completed' })).toBe(true);
    expect(isHandledEvent('deployment_status', { action: 'created' })).toBe(true);
    expect(
      isHandledEvent('push', { ref: 'refs/heads/main', repository: { default_branch: 'main' } }),
    ).toBe(true);
    expect(
      isHandledEvent('check_run', { action: 'rerequested', check_run: { app: { id: 42 } } }, '42'),
    ).toBe(true);
    expect(
      isHandledEvent('check_run', { action: 'rerequested', check_run: { app: { id: 7 } } }, '42'),
    ).toBe(false);
    expect(isHandledEvent('toString', {})).toBe(false);
  });
});
