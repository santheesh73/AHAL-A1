// The live dashboard API under test (B7): real handlers, Postgres 16 (Testcontainers), the fake GitHub OAuth server,
// an in-memory permission cache and a clock the test moves. `login()` walks the real OAuth flow (E01 → E02).
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

import { createDb, migrate, type DbClient } from '@ahal/db';
import { createGitHubUserClient } from '@ahal/github';

import { createTokenCipher } from '../src/auth/crypto.js';
import { memoryPermissionCache, type PermissionCache } from '../src/auth/visibility.js';
import { startFakeGitHubOAuth, type FakeGitHubOAuth } from './fake-github-oauth.js';
import { buildTestApp, testEnv } from './helpers.js';

export const CLIENT = { id: 'Iv1.testclient', secret: 'test-client-secret' };

export interface Session {
  cookie: string;
  csrf: string;
}

export interface LiveHarness {
  app: FastifyInstance;
  db: DbClient;
  github: FakeGitHubOAuth;
  cache: PermissionCache;
  clock: { now: Date };
  /** Moves the clock forward. */
  advance(ms: number): void;
  /** Logs in through E01 → E02 as this fake GitHub user; returns the session cookie and the CSRF token (E04). */
  login(login: string, returnTo?: string): Promise<Session>;
  /** Another API instance on the same database, GitHub and clock, with its own memory (permission cache). */
  otherInstance(env?: Record<string, string>): Promise<FastifyInstance>;
  close(): Promise<void>;
}

/** `name=value` pairs of the response's Set-Cookie headers that set a value (not clear it). */
export const cookiesOf = (res: LightMyRequestResponse): string =>
  res.cookies
    .filter((c) => c.value !== '')
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

export async function startLiveHarness(
  options: {
    start?: Date;
    container?: StartedPostgreSqlContainer;
    seedUser?: { login: string; installationId: string };
  } = {},
): Promise<LiveHarness> {
  const container =
    options.container ?? (await new PostgreSqlContainer('postgres:16-alpine').start());
  const db = createDb(container.getConnectionUri(), { max: 4 });
  await migrate(db);
  const clock = { now: options.start ?? new Date('2026-12-01T12:00:00Z') };
  const github = await startFakeGitHubOAuth({
    clientId: CLIENT.id,
    clientSecret: CLIENT.secret,
    now: () => clock.now.getTime(),
  });
  const cache = memoryPermissionCache(() => clock.now.getTime());
  const instance = (permissions: typeof cache, env: Record<string, string> = {}) =>
    buildTestApp({
      env: {
        GITHUB_CLIENT_ID: CLIENT.id,
        GITHUB_CLIENT_SECRET: CLIENT.secret,
        GITHUB_OAUTH_URL: github.url,
        GITHUB_API_URL: github.url,
        ...env,
      },
      dashboard: {
        db,
        github: createGitHubUserClient({
          clientId: CLIENT.id,
          clientSecret: CLIENT.secret,
          oauthUrl: github.url,
          apiUrl: github.url,
        }),
        cache: permissions,
        cipher: createTokenCipher(testEnv.SESSION_SECRET),
        now: () => clock.now,
        webOrigin: testEnv.WEB_ORIGIN,
        ...(options.seedUser ? { seedUser: options.seedUser } : {}),
      },
    });
  const app = await instance(cache);
  const others: Awaited<ReturnType<typeof instance>>[] = [];

  async function login(login: string, returnTo = '/repos'): Promise<Session> {
    const start = await app.inject({
      url: `/api/v1/auth/github/login?returnTo=${encodeURIComponent(returnTo)}`,
    });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const done = await app.inject({
      url: `/api/v1/auth/github/callback?code=${github.issueCode(login)}&state=${state}`,
      headers: { cookie: cookiesOf(start) },
    });
    if (done.statusCode !== 302) throw new Error(`login failed: ${done.statusCode} ${done.body}`);
    const cookie = cookiesOf(done);
    const me = await app.inject({ url: '/api/v1/me', headers: { cookie } });
    if (me.statusCode !== 200) throw new Error(`GET /me failed: ${me.statusCode} ${me.body}`);
    return { cookie, csrf: me.json<{ csrfToken: string }>().csrfToken };
  }

  return {
    app,
    db,
    github,
    cache,
    clock,
    advance: (ms) => {
      clock.now = new Date(clock.now.getTime() + ms);
    },
    login,
    async otherInstance(env) {
      const other = await instance(
        memoryPermissionCache(() => clock.now.getTime()),
        env,
      );
      others.push(other);
      return other;
    },
    async close() {
      for (const o of others) await o.close();
      await app.close();
      await github.close();
      await db.close();
      if (!options.container) await container.stop();
    },
  };
}
