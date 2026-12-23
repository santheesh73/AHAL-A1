// SEED_USER_GITHUB_LOGIN (dev only): the configured login sees the seeded mock world as admin although GitHub grants it
// nothing; any other login still gets 404. Sign-in is the real OAuth flow against the fake GitHub.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MOCK_WORLD, seedMockWorld } from '@ahal/db/mock-world';

import { permissionKey } from '../src/auth/visibility.js';
import { startLiveHarness, type LiveHarness, type Session } from './live-harness.js';
import { OUTSIDER, useMockWorld } from './mock-world-github.js';

const SEED_LOGIN = 'Seed-Dev';
const STOREFRONT = 'repo_01JD8Y6Q3W';

describe('SEED_USER_GITHUB_LOGIN', () => {
  let h: LiveHarness;
  let seed: Session;
  let outsider: Session;

  const get = (url: string, s: Session) =>
    h.app.inject({ url: `/api/v1${url}`, headers: { cookie: s.cookie } });

  beforeAll(async () => {
    h = await startLiveHarness({
      // Case differs from the GitHub login: the match is case-insensitive.
      seedUser: { login: SEED_LOGIN.toLowerCase(), installationId: MOCK_WORLD.installation.id },
    });
    useMockWorld(h.github);
    h.github.users.set(SEED_LOGIN, {
      id: 7_777_777,
      login: SEED_LOGIN,
      name: null,
      avatarUrl: 'https://avatars.githubusercontent.com/u/7777777',
    });
    // Before the seed runs, the switch grants nothing.
    const early = await h.login(SEED_LOGIN);
    expect((await get('/repos', early)).json()).toMatchObject({ data: [] });
    await seedMockWorld(h.db);
    seed = await h.login(SEED_LOGIN);
    outsider = await h.login(OUTSIDER);
  }, 180_000);
  afterAll(async () => {
    await h?.close();
  });

  it('shows every enabled mock-world repository to the seed user', async () => {
    const repos = (await get('/repos', seed)).json<{ data: { id: string }[] }>();
    const ids = repos.data.map((r) => r.id).sort();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toContain(STOREFRONT);
    expect((await get(`/repos/${STOREFRONT}`, seed)).statusCode).toBe(200);
    const me = (await get('/me', seed)).json<{ installations: { id: string }[] }>();
    expect(me.installations.map((i) => i.id)).toEqual([MOCK_WORLD.installation.id]);
  });

  it('lets the seed user change settings (E16 needs admin)', async () => {
    const current = await get(`/repos/${STOREFRONT}/settings`, seed);
    expect(current.statusCode).toBe(200);
    const me = (await get('/me', seed)).json<{ csrfToken: string }>();
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/repos/${STOREFRONT}/settings`,
      headers: {
        cookie: seed.cookie,
        'x-csrf-token': me.csrfToken,
        'if-match': current.headers.etag as string,
      },
      payload: { commentThreshold: 45 },
    });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('never stores the grant in the permission cache', async () => {
    const me = (await get('/me', seed)).json<{ user: { id: string } }>();
    const cached = await h.cache.get(permissionKey(me.user.id));
    expect(cached).not.toBeNull();
    expect(cached).not.toContain(MOCK_WORLD.installation.id);
  });

  it('answers 503 when GitHub is down, keeps the session, and recovers', async () => {
    const me = (await get('/me', seed)).json<{ user: { id: string } }>();
    await h.cache.del(permissionKey(me.user.id));
    h.github.failListings = 502;
    try {
      const res = await get('/repos', seed);
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ code: 'unavailable' });
      expect(res.headers['retry-after']).toBe('5');
      // Rate-limited by GitHub: retrying before the limit resets is no use.
      h.github.failListings = 403;
      h.github.rateLimitReset = h.clock.now.getTime() / 1000 + 900;
      const limited = await get('/repos', seed);
      expect(limited.statusCode).toBe(503);
      expect(limited.headers['retry-after']).toBe('900');
    } finally {
      h.github.failListings = null;
      h.github.rateLimitReset = null;
    }
    expect((await get('/repos', seed)).statusCode).toBe(200);
  });

  it('still answers 404 to any other login', async () => {
    expect((await get('/repos', outsider)).json()).toMatchObject({ data: [] });
    const res = await get(`/repos/${STOREFRONT}`, outsider);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'not_found' });
  });
});
