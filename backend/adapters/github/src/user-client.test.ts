import { describe, expect, it } from 'vitest';

import { GitHubApiError } from './issues.js';
import { createGitHubUserClient, OAuthGrantError } from './user-client.js';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const NOW = new Date('2026-12-07T10:00:00Z');

function client(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const c = createGitHubUserClient({
    clientId: 'Iv1.abc',
    clientSecret: 'shh',
    oauthUrl: 'http://localhost:9/',
    apiUrl: 'http://localhost:9/api',
    now: () => NOW.getTime(),
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return await Promise.resolve().then(() => handler(url, init));
    }) as typeof fetch,
  });
  return { c, calls };
}

describe('GitHub user client', () => {
  it('builds the consent URL with the client ID and state', () => {
    const { c } = client(() => json(500, {}));
    expect(c.authorizeUrl('st/ate')).toBe(
      'http://localhost:9/login/oauth/authorize?client_id=Iv1.abc&state=st%2Fate',
    );
  });

  it('exchanges a code and refreshes, turning expiries into times', async () => {
    const { c, calls } = client(() =>
      json(200, {
        access_token: 'ghu_x',
        expires_in: 28800,
        refresh_token: 'ghr_y',
        refresh_token_expires_in: 15897600,
        token_type: 'bearer',
      }),
    );
    expect(await c.exchangeCode('code1', NOW)).toEqual({
      accessToken: 'ghu_x',
      expiresAt: new Date('2026-12-07T18:00:00Z'),
      refreshToken: 'ghr_y',
      refreshExpiresAt: new Date(NOW.getTime() + 15897600_000),
    });
    expect(calls[0]!.url).toBe('http://localhost:9/login/oauth/access_token');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      client_id: 'Iv1.abc',
      client_secret: 'shh',
      code: 'code1',
    });
    await c.refresh('ghr_y', NOW);
    expect(JSON.parse(calls[1]!.init.body as string)).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'ghr_y',
    });
  });

  it('treats a token without expiry as non-expiring', async () => {
    const { c } = client(() => json(200, { access_token: 'gho_z', token_type: 'bearer' }));
    expect(await c.exchangeCode('c', NOW)).toEqual({
      accessToken: 'gho_z',
      expiresAt: null,
      refreshToken: null,
      refreshExpiresAt: null,
    });
  });

  it('surfaces a refused grant without echoing secrets', async () => {
    const { c } = client(() =>
      json(200, { error: 'bad_verification_code', error_description: 'The code is wrong' }),
    );
    const err = await c.exchangeCode('secret-code', NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuthGrantError);
    expect(String(err)).not.toMatch(/secret-code|shh/);
    const { c: down } = client(() => json(502, {}));
    await expect(down.exchangeCode('c', NOW)).rejects.toBeInstanceOf(GitHubApiError);
  });

  it('reads the user, with a fallback avatar and null name', async () => {
    const { c, calls } = client(() => json(200, { id: 7, login: 'octocat', name: '' }));
    expect(await c.user('ghu_x')).toEqual({
      id: 7,
      login: 'octocat',
      name: null,
      avatarUrl: 'https://avatars.githubusercontent.com/u/7',
    });
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer ghu_x');
    expect(calls[0]!.url).toBe('http://localhost:9/api/user');
  });

  it('pages through installations and their repositories with permissions', async () => {
    const { c, calls } = client((url) => {
      if (url.endsWith('/user/installations?per_page=100'))
        return json(
          200,
          { installations: [{ id: 1, account: { login: 'org', type: 'Organization' } }] },
          { link: '<http://localhost:9/api/user/installations?page=2>; rel="next"' },
        );
      if (url.endsWith('/user/installations?page=2'))
        return json(200, { installations: [{ id: 2, account: { login: 'me', type: 'User' } }] });
      return json(200, {
        repositories: [
          { id: 10, full_name: 'org/a', permissions: { admin: false, maintain: true, pull: true } },
          { id: 11, full_name: 'org/b', permissions: { pull: true } },
        ],
      });
    });
    expect(await c.installations('t')).toEqual([
      { id: 1, accountLogin: 'org', accountType: 'organization' },
      { id: 2, accountLogin: 'me', accountType: 'user' },
    ]);
    expect(await c.installationRepos('t', 1)).toEqual([
      { githubRepoId: 10, fullName: 'org/a', canAdmin: true },
      { githubRepoId: 11, fullName: 'org/b', canAdmin: false },
    ]);
    expect(calls.map((x) => x.url)).toEqual([
      'http://localhost:9/api/user/installations?per_page=100',
      'http://localhost:9/api/user/installations?page=2',
      'http://localhost:9/api/user/installations/1/repositories?per_page=100',
    ]);
  });

  it('reports a revoked token as a 401 GitHubApiError', async () => {
    const { c } = client(() => json(401, { message: 'Bad credentials' }));
    const err = (await c.user('t').catch((e: unknown) => e)) as GitHubApiError;
    expect(err).toBeInstanceOf(GitHubApiError);
    expect(err.status).toBe(401);
  });

  it('says when a rate limit ends, and treats no answer as an outage', async () => {
    const resetOf = async (status: number, headers: Record<string, string>) => {
      const { c } = client(() => json(status, {}, headers));
      const [api, oauth] = await Promise.all([
        c.user('t').catch((e: unknown) => e),
        c.exchangeCode('c', NOW).catch((e: unknown) => e),
      ]);
      expect((oauth as GitHubApiError).rateLimitReset).toBe((api as GitHubApiError).rateLimitReset);
      return (api as GitHubApiError).rateLimitReset;
    };
    const s = NOW.getTime() / 1000;
    const primary = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(s + 900) };
    expect(await resetOf(403, primary)).toBe(s + 900);
    // Secondary limits: `Retry-After`, with quota left (or next to the primary limit's reset).
    expect(await resetOf(403, { 'x-ratelimit-remaining': '42', 'retry-after': '60' })).toBe(s + 60);
    expect(await resetOf(429, { ...primary, 'retry-after': '60' })).toBe(s + 60);
    expect(await resetOf(403, { ...primary, 'x-ratelimit-reset': 'soon' })).toBeNull();
    expect(await resetOf(403, {})).toBeNull();
    expect(await resetOf(502, primary)).toBeNull();

    const { c } = client(() => {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    });
    const down = await c.user('ghu_secret').catch((e: unknown) => e);
    expect(down).toBeInstanceOf(GitHubApiError);
    expect(down).toMatchObject({ status: 0, message: 'GitHub did not answer (ECONNREFUSED)' });
  });

  it('never sends the token to a pagination link on another origin', async () => {
    const { c, calls } = client(() =>
      json(
        200,
        { installations: [] },
        { link: '<https://elsewhere.example/user/installations?page=2>; rel="next"' },
      ),
    );
    await expect(c.installations('t')).rejects.toThrow(/pagination link left/);
    expect(calls.map((x) => new URL(x.url).host)).toEqual(['localhost:9']);
  });
});
