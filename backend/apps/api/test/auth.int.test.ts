// E01–E04 live (B7): the OAuth flow against the fake GitHub, sessions in Postgres, CSRF, sliding expiry, user-token
// refresh and revocation, and the 5-minute permission cache.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addRepos, registerInstallation, withTenant } from '@ahal/db';

import { sha256Hex } from '../src/auth/crypto.js';
import { webOriginOf } from '../src/plugins/security.js';
import { cookiesOf, startLiveHarness, type LiveHarness } from './live-harness.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

describe('dashboard auth (E01–E04) against Postgres and a fake GitHub', () => {
  let h: LiveHarness;

  beforeAll(async () => {
    h = await startLiveHarness();
    await registerInstallation(h.db, {
      id: 'inst_000000001A',
      githubInstallationId: 42,
      accountLogin: 'octo-org',
      accountType: 'organization',
    });
    await withTenant(h.db, 'inst_000000001A', (tx) =>
      addRepos(tx, [
        {
          id: 'repo_0000017HWD',
          githubRepoId: 1296269,
          fullName: 'octo-org/hello-world',
          defaultBranch: 'main',
        },
        {
          id: 'repo_0000017HWE',
          githubRepoId: 1296270,
          fullName: 'octo-org/spoon-knife',
          defaultBranch: 'main',
        },
      ]),
    );
    h.github.users.set('octocat', {
      id: 583231,
      login: 'octocat',
      name: 'The Octocat',
      avatarUrl: 'https://avatars.githubusercontent.com/u/583231',
    });
    h.github.users.set('mona', {
      id: 2,
      login: 'mona',
      name: null,
      avatarUrl: 'https://avatars.githubusercontent.com/u/2',
    });
    h.github.installations.push(
      {
        id: 42,
        accountLogin: 'octo-org',
        accountType: 'Organization',
        repos: [
          { id: 1296269, fullName: 'octo-org/hello-world', access: { octocat: 'admin' } },
          {
            id: 1296270,
            fullName: 'octo-org/spoon-knife',
            access: { octocat: 'read', mona: 'read' },
          },
        ],
      },
      // Installed on GitHub but never registered with AHAL (e.g. its installation webhook not processed yet).
      {
        id: 99,
        accountLogin: 'elsewhere',
        accountType: 'User',
        repos: [{ id: 5, fullName: 'elsewhere/x', access: { octocat: 'admin' } }],
      },
    );
  }, 120_000);
  afterAll(async () => {
    await h?.close();
  });

  it('E01 redirects to GitHub with a signed, short-lived state cookie; returnTo must be relative', async () => {
    const res = await h.app.inject({ url: '/api/v1/auth/github/login?returnTo=/repos/x' });
    expect(res.statusCode).toBe(302);
    const location = new URL(res.headers.location as string);
    expect(`${location.origin}${location.pathname}`).toBe(`${h.github.url}/login/oauth/authorize`);
    expect(location.searchParams.get('client_id')).toBe('Iv1.testclient');
    expect(location.searchParams.get('state')).toMatch(/^[\w-]{43}$/);
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/^ahal_oauth_state=/);
    expect(setCookie).toMatch(/Max-Age=600/);
    expect(setCookie).toMatch(/Path=\/api\/v1\/auth\/github/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    for (const bad of ['https://evil.example/x', '//evil.example', 'repos'])
      expect(
        (
          await h.app.inject({
            url: `/api/v1/auth/github/login?returnTo=${encodeURIComponent(bad)}`,
          })
        ).statusCode,
      ).toBe(400);
  });

  it('E02 checks the state, handles a cancel, and sets the session cookie', async () => {
    const start = await h.app.inject({ url: '/api/v1/auth/github/login?returnTo=/prs?x=1' });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const cookie = cookiesOf(start);
    const callback = (q: string, c = cookie) =>
      h.app.inject({ url: `/api/v1/auth/github/callback?${q}`, headers: { cookie: c } });

    const mismatch = await callback(`code=${h.github.issueCode('octocat')}&state=other`);
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json()).toMatchObject({ code: 'invalid_oauth_state' });
    expect((await callback(`code=c&state=${state}`, '')).json()).toMatchObject({
      code: 'invalid_oauth_state',
    });
    const forged = cookie.replace(/ahal_oauth_state=[^.]+/, 'ahal_oauth_state=forged');
    expect((await callback(`code=c&state=${state}`, forged)).json()).toMatchObject({
      code: 'invalid_oauth_state',
    });

    const cancelled = await callback(`error=access_denied&state=${state}`);
    expect(cancelled.statusCode).toBe(302);
    expect(cancelled.headers.location).toBe('http://localhost:5173/login?error=access_denied');

    const ok = await callback(`code=${h.github.issueCode('octocat')}&state=${state}`);
    expect(ok.statusCode).toBe(302);
    expect(ok.headers.location).toBe('http://localhost:5173/prs?x=1');
    const session = (ok.headers['set-cookie'] as string[]).find((c) =>
      c.startsWith('ahal_session='),
    )!;
    expect(session).toMatch(/Max-Age=1209600/);
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/Secure/);
    expect(session).toMatch(/SameSite=Lax/);
    expect(session).toMatch(/Path=\//);
    // A code is single-use.
    const reused = await callback(`code=spent&state=${state}`);
    expect(reused.statusCode).toBe(400);
    expect(reused.json()).toMatchObject({ code: 'bad_request' });
  });

  it('stores only the session ID hash and encrypted GitHub tokens', async () => {
    const s = await h.login('octocat');
    const raw = decodeURIComponent(s.cookie.match(/ahal_session=([^;]+)/)![1]!).split('.')[0]!;
    const { rows } = await h.db.pool.query<Record<string, unknown>>('SELECT * FROM sessions');
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(raw);
    expect(dump).not.toMatch(/ghu_|ghr_/);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(String(r.id_hash)))).toBe(true);
  });

  it('E04 returns the user, the AHAL installations they can see with visible repo counts, and the CSRF token', async () => {
    const s = await h.login('octocat');
    const me = await h.app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({
      user: {
        id: 'usr_000000HSHZ',
        githubLogin: 'octocat',
        name: 'The Octocat',
        avatarUrl: 'https://avatars.githubusercontent.com/u/583231',
      },
      installations: [
        {
          id: 'inst_000000001A',
          accountLogin: 'octo-org',
          accountType: 'organization',
          repoCount: 2,
        },
      ],
      csrfToken: s.csrf,
    });
    expect(s.csrf).toMatch(/^[0-9a-f]{32}$/);
    const mona = await h.login('mona');
    const monaMe = await h.app.inject({ url: '/api/v1/me', headers: { cookie: mona.cookie } });
    expect(monaMe.json()).toMatchObject({
      user: { name: null },
      installations: [{ repoCount: 1 }],
    });
  });

  it('answers 401 without a valid session', async () => {
    for (const cookie of ['', 'ahal_session=unsigned', 'ahal_session=abc.def']) {
      const res = await h.app.inject({ url: '/api/v1/me', headers: cookie ? { cookie } : {} });
      expect(res.statusCode).toBe(401);
      expect(res.headers['content-type']).toMatch(/problem\+json/);
      expect(res.json()).toMatchObject({ code: 'unauthenticated' });
    }
  });

  it('E03 needs the CSRF token, then ends the session', async () => {
    const s = await h.login('octocat');
    const logout = (headers: Record<string, string>) =>
      h.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers });
    expect((await logout({})).statusCode).toBe(401);
    for (const token of [undefined, 'wrong', `${s.csrf}x`]) {
      const res = await logout({ cookie: s.cookie, ...(token ? { 'x-csrf-token': token } : {}) });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'csrf_failed' });
    }
    const ok = await logout({ cookie: s.cookie, 'x-csrf-token': s.csrf });
    expect(ok.statusCode).toBe(204);
    expect(String(ok.headers['set-cookie'])).toMatch(/ahal_session=;/);
    expect(
      (await h.app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } })).statusCode,
    ).toBe(401);
  });

  it('refuses a write from another origin even with a valid CSRF token (ADR 0022)', async () => {
    const s = await h.login('octocat');
    const logout = (origin: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, origin },
      });
    for (const origin of ['https://evil.example', 'null', 'http://localhost:5173.evil.example']) {
      const res = await logout(origin);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'csrf_failed' });
    }
    const ok = await logout('http://localhost:5173');
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['cache-control']).toBe('no-store');
  });

  it('compares origins the way browsers send them, whatever WEB_ORIGIN looks like', () => {
    for (const configured of ['https://App.example.com/', 'https://app.example.com:443/ahal'])
      expect(webOriginOf(configured)).toBe('https://app.example.com');
  });

  it('no signed cookie buys a fresh sign-in bucket', async () => {
    const start = (cookie?: string) =>
      h.app.inject({
        url: '/api/v1/auth/github/login?returnTo=/repos',
        remoteAddress: '198.51.100.20',
        headers: cookie ? { cookie } : {},
      });
    const codes: number[] = [];
    let cookie: string | undefined;
    for (let i = 0; i < 21; i++) {
      const res = await start(cookie);
      codes.push(res.statusCode);
      const state = /ahal_oauth_state=([^;]+)/.exec(String(res.headers['set-cookie']))?.[1];
      if (state) cookie = `ahal_session=${state}`;
    }
    expect(codes).toEqual([...Array<number>(20).fill(302), 429]);
    // Nor a fresh global bucket: the state value is not a session ID.
    const me = () =>
      h.app.inject({
        url: '/api/v1/me',
        remoteAddress: '198.51.100.20',
        headers: { cookie: cookie! },
      });
    const [a, b] = [await me(), await me()];
    expect(Number(b.headers['ratelimit-remaining'])).toBe(
      Number(a.headers['ratelimit-remaining']) - 1,
    );
    const noCookie = await h.app.inject({ url: '/api/v1/me', remoteAddress: '198.51.100.20' });
    expect(Number(noCookie.headers['ratelimit-remaining'])).toBe(
      Number(b.headers['ratelimit-remaining']) - 1,
    );
  });

  it('a forged X-Forwarded-For buys no fresh sign-in bucket behind one proxy, and clients do not share one', async () => {
    // TRUST_PROXY=1: the proxy appends the real client; what the client itself sent stands before it.
    const app = await h.otherInstance({ TRUST_PROXY: '1' });
    const login = (xff: string) =>
      app.inject({
        url: '/api/v1/auth/github/login?returnTo=/repos',
        remoteAddress: '10.0.0.1',
        headers: { 'x-forwarded-for': xff },
      });
    const codes: number[] = [];
    for (let i = 0; i < 21; i++)
      codes.push((await login(`203.0.113.${i}, 198.51.100.30`)).statusCode);
    expect(codes).toEqual([...Array<number>(20).fill(302), 429]);
    expect((await login('198.51.100.31')).statusCode).toBe(302);
  });

  it('counts refused writes: the 61st in a minute is 429, reads go on', async () => {
    const s = await h.login('octocat');
    const headers = { cookie: s.cookie, 'x-csrf-token': 'wrong' };
    const write = () => h.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers });
    for (let i = 0; i < 60; i++) expect((await write()).statusCode).toBe(403);
    const res = await write();
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'rate_limited' });
    expect(res.headers['retry-after']).toBeDefined();
    const me = await h.app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.headers['cache-control']).toBe('private, no-cache');
  });

  it('slides the 14-day expiry (written at most hourly) and expires idle sessions', async () => {
    const s = await h.login('octocat');
    const me = () => h.app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } });
    h.advance(10 * 60_000);
    expect((await me()).headers['set-cookie']).toBeUndefined(); // under an hour: no write
    h.advance(2 * HOUR);
    const slid = await me();
    expect(String(slid.headers['set-cookie'])).toMatch(/ahal_session=.*Max-Age=1209600/);
    h.advance(13.5 * DAY); // 13.5 days after the slide: still inside its 14 days
    expect((await me()).statusCode).toBe(200);
    h.advance(14.5 * DAY);
    expect((await me()).statusCode).toBe(401);
    // The next login anywhere deletes the expired row, sealed GitHub tokens included.
    const hash = sha256Hex(decodeURIComponent(s.cookie.split('=')[1]!).split('.')[0]!);
    const rows = () => h.db.pool.query('SELECT 1 FROM sessions WHERE id_hash = $1', [hash]);
    expect((await rows()).rowCount).toBe(1);
    await h.login('octocat');
    expect((await rows()).rowCount).toBe(0);
  });

  it('refreshes once when two API instances find the token expired at the same time', async () => {
    const s = await h.login('mona');
    const other = await h.otherInstance();
    h.advance(9 * HOUR);
    const refreshes = () => h.github.calls.filter((p) => p === '/login/oauth/access_token').length;
    const before = refreshes();
    const [a, b] = await Promise.all(
      [h.app, other].map((app) => app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } })),
    );
    expect([a!.statusCode, b!.statusCode]).toEqual([200, 200]);
    expect(refreshes()).toBe(before + 1); // the second instance used the token the first one stored
    expect(
      (await h.app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } })).statusCode,
    ).toBe(200);
  });

  it('refreshes an expired GitHub user token, and ends the session when GitHub revokes it', async () => {
    const s = await h.login('mona');
    const me = () => h.app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } });
    h.advance(9 * HOUR); // the 8-hour token has expired and the permission cache too
    const before = h.github.calls.filter((p) => p === '/login/oauth/access_token').length;
    expect((await me()).statusCode).toBe(200);
    expect(h.github.calls.filter((p) => p === '/login/oauth/access_token').length).toBe(before + 1);
    const monaSessions = async () =>
      (
        await h.db.pool.query(
          `SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.login = 'mona'`,
        )
      ).rowCount;
    const sessionsBefore = await monaSessions();
    h.github.revoke('mona');
    expect((await me()).statusCode).toBe(200); // cached permissions: GitHub is not asked
    h.advance(6 * 60_000);
    const res = await me();
    expect(res.statusCode).toBe(401);
    expect(String(res.headers['set-cookie'])).toMatch(/ahal_session=;/);
    expect(await monaSessions()).toBe(sessionsBefore! - 1); // this session's row is deleted
  });

  it('caches permissions for 5 minutes', async () => {
    const s = await h.login('octocat');
    const count = async () =>
      (await h.app.inject({ url: '/api/v1/me', headers: { cookie: s.cookie } })).json<{
        installations: { repoCount: number }[];
      }>().installations[0]?.repoCount ?? 0;
    expect(await count()).toBe(2);
    const repo = h.github.installations[0]!.repos[0]!;
    const saved = repo.access;
    repo.access = {};
    expect(await count()).toBe(2);
    h.advance(5 * 60_000 + 1);
    expect(await count()).toBe(1);
    repo.access = saved;
  });
});
