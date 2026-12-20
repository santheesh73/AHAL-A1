// S05/S06 against Postgres 16 and the seeded mock world, with a local fake GitHub Actions OIDC issuer (B11).
import { gzipSync } from 'node:zlib';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ProblemDetailsSchema } from '@ahal/contracts';
import {
  coverageCandidates,
  coverageEntries,
  createDb,
  migrate,
  registerInstallation,
  addRepos,
  setSuspended,
  withTenant,
  type DbClient,
} from '@ahal/db';
import { MOCK_WORLD, seedMockWorld } from '@ahal/db/mock-world';

import { createOidcVerifier } from '../src/auth/oidc.js';
import { ACTIONS_RATE_LIMITS, UNKNOWN_REPO_TTL_MS } from '../src/routes/actions.js';
import {
  actionsClaims,
  startFakeOidcIssuer,
  type FakeOidcIssuer,
} from '../src/testing/fake-oidc.js';
import { buildTestApp } from './helpers.js';

const STOREFRONT = MOCK_WORLD.repos[0]!;
const INST = MOCK_WORLD.installation.id;
const SHA = 'c'.repeat(40);
const HEAD_482 = '9f2c4e1a7b3d5f6e8a0c2b4d6f8e0a1c3e5b7d9f';

describe('S05/S06 GitHub Actions endpoints (live, local)', () => {
  let container: StartedPostgreSqlContainer;
  let db: DbClient;
  let oidc: FakeOidcIssuer;
  let app: FastifyInstance;
  let clock = new Date('2026-12-10T00:00:00Z');
  /** Moves past the API's cache of unknown repositories (a 404 is remembered for UNKNOWN_REPO_TTL_MS). */
  const forgetUnknownRepos = () => {
    clock = new Date(clock.getTime() + UNKNOWN_REPO_TTL_MS + 1);
  };

  const token = (
    over: { ref?: string; sha?: string; repositoryId?: number; eventName?: string } = {},
    extra: Record<string, unknown> = {},
  ) =>
    oidc.sign({
      ...actionsClaims({
        repositoryId: over.repositoryId ?? STOREFRONT.githubRepoId,
        repository: STOREFRONT.fullName,
        ref: over.ref ?? 'refs/heads/main',
        sha: over.sha ?? SHA,
        runId: 4242,
        ...(over.eventName ? { eventName: over.eventName } : {}),
      }),
      ...extra,
    });
  const upload = (body: unknown, auth: string, gzip = false) =>
    app.inject({
      method: 'POST',
      url: '/actions/coverage',
      headers: {
        authorization: `Bearer ${auth}`,
        'content-type': 'application/json',
        ...(gzip ? { 'content-encoding': 'gzip' } : {}),
      },
      payload: gzip ? gzipSync(JSON.stringify(body)) : JSON.stringify(body),
    });
  const selected = (pr: number, sha: string, auth: string) =>
    app.inject({
      method: 'GET',
      url: `/actions/selected-tests?pr=${pr}&sha=${sha}`,
      headers: { authorization: `Bearer ${auth}` },
    });
  const body = (entries: unknown[], sha = SHA) => ({ v: 1, sha, runner: 'vitest', entries });
  const entry = {
    testFile: 'src/cart/__tests__/totals.test.ts',
    file: 'src/cart/totals.ts',
    ranges: [[1, 40]],
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    db = createDb(container.getConnectionUri(), { max: 4 });
    await migrate(db);
    await seedMockWorld(db);
    oidc = await startFakeOidcIssuer({ now: () => clock.getTime() });
    app = await buildTestApp({
      env: { ACTIONS_OIDC_ISSUER: oidc.issuer },
      actions: {
        db,
        verifier: createOidcVerifier({
          issuer: oidc.issuer,
          audience: 'ahal',
          now: () => clock.getTime(),
        }),
        now: () => clock,
      },
    });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await oidc?.close();
    await db?.close();
    await container?.stop();
  });

  it('S05 stores a gzip upload from the default branch, paths and lines only', async () => {
    const res = await upload(
      body([entry, { ...entry, testFile: 'src/api/__tests__/checkout.test.ts' }]),
      token(),
      true,
    );
    expect(res.statusCode).toBe(202);
    const { uploadId, entries } = res.json<{ uploadId: string; entries: number }>();
    expect(entries).toBe(2);
    const stored = await withTenant(db, INST, async (tx) => ({
      candidates: await coverageCandidates(tx, STOREFRONT.id),
      entries: await coverageEntries(tx, uploadId),
    }));
    expect(stored.candidates).toEqual([
      {
        id: uploadId,
        commitSha: SHA,
        runner: 'vitest',
        entries: 2,
        uploadedAt: clock.toISOString(),
      },
    ]);
    expect(stored.entries.map((e) => e.testFile)).toEqual([
      'src/api/__tests__/checkout.test.ts',
      'src/cart/__tests__/totals.test.ts',
    ]);
    const run = await withTenant(db, INST, (tx) =>
      tx.query<{ run_id: string }>('SELECT run_id FROM coverage_uploads WHERE id = $1', [uploadId]),
    );
    expect(Number(run.rows[0]!.run_id)).toBe(4242);
  });

  it('S05 refuses bad tokens, other branches, a sha mismatch, bad bodies and oversized uploads', async () => {
    const status = async (
      p: Promise<{ statusCode: number; json: () => unknown }>,
      code: number,
      errorCode: string,
    ) => {
      const res = await p;
      expect(res.statusCode).toBe(code);
      expect(ProblemDetailsSchema.parse(res.json()).code).toBe(errorCode);
    };
    await status(
      app.inject({ method: 'POST', url: '/actions/coverage', payload: body([entry]) }),
      401,
      'unauthenticated',
    );
    // Authentication runs before the body is read: an anonymous 11 MB body is a 401, not a 400.
    await status(
      app.inject({
        method: 'POST',
        url: '/actions/coverage',
        headers: { 'content-type': 'application/json' },
        payload: Buffer.alloc(11 * 1024 * 1024, 0x20),
      }),
      401,
      'unauthenticated',
    );
    await status(upload(body([entry]), token({}, { aud: 'someone-else' })), 401, 'unauthenticated');
    await status(
      upload(body([entry]), token({}, { exp: clock.getTime() / 1000 - 3600 })),
      401,
      'unauthenticated',
    );
    await status(upload(body([entry]), token({ repositoryId: 999_999 })), 404, 'not_found');
    await status(upload(body([entry]), token({ ref: 'refs/heads/feature' })), 409, 'conflict');
    await status(upload(body([entry]), token({ ref: 'refs/pull/482/merge' })), 409, 'conflict');
    // pull_request_target runs on the default branch's ref but check out PR code: never coverage.
    await status(
      upload(body([entry]), token({ eventName: 'pull_request_target' })),
      409,
      'conflict',
    );
    await status(upload(body([entry], 'd'.repeat(40)), token()), 409, 'conflict');
    await status(
      upload(body([{ ...entry, file: '../etc/passwd' }]), token()),
      422,
      'validation_failed',
    );
    await status(upload(body([{ ...entry, source: 'secret' }]), token()), 422, 'validation_failed');
    const notJson = await app.inject({
      method: 'POST',
      url: '/actions/coverage',
      headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
      payload: '{nope',
    });
    expect(notJson.statusCode).toBe(400);
    const badGzip = await app.inject({
      method: 'POST',
      url: '/actions/coverage',
      headers: {
        authorization: `Bearer ${token()}`,
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      },
      payload: 'not gzip',
    });
    expect(badGzip.statusCode).toBe(400);
    // 11 MB of whitespace compresses to a few KB: the decompressed cap applies.
    const bomb = await app.inject({
      method: 'POST',
      url: '/actions/coverage',
      headers: {
        authorization: `Bearer ${token()}`,
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      },
      payload: gzipSync(Buffer.alloc(11 * 1024 * 1024, 0x20)),
    });
    expect(bomb.statusCode).toBe(400);
    const many = Array.from({ length: 200_001 }, () => 0);
    await status(upload(body(many), token()), 422, 'validation_failed');
  });

  it('S05 refuses a disabled repository and a suspended installation', async () => {
    await setSuspended(db, MOCK_WORLD.installation.githubInstallationId, true);
    expect((await upload(body([entry]), token())).statusCode).toBe(404);
    await setSuspended(db, MOCK_WORLD.installation.githubInstallationId, false);
    await withTenant(db, INST, (tx) =>
      tx.query('UPDATE repos SET disabled_at = now() WHERE id = $1', [STOREFRONT.id]),
    );
    expect((await upload(body([entry]), token())).statusCode).toBe(404);
    await withTenant(db, INST, (tx) =>
      tx.query('UPDATE repos SET disabled_at = NULL WHERE id = $1', [STOREFRONT.id]),
    );
    // The 404 is cached, so the re-enabled repository answers again only after the cache window.
    expect((await upload(body([entry]), token())).statusCode).toBe(404);
    forgetUnknownRepos();
    expect((await upload(body([entry]), token())).statusCode).toBe(202);
  });

  it('S05 finds a repository that moved to another installation', async () => {
    // A second installation holds the same GitHub repository; the first one disables it.
    const other = { id: 'inst_0000000099', githubInstallationId: 99, accountLogin: 'new-owner' };
    await registerInstallation(db, other);
    await withTenant(db, other.id, (tx) =>
      addRepos(tx, [
        {
          id: 'repo_0000000099',
          githubRepoId: STOREFRONT.githubRepoId,
          fullName: 'new-owner/storefront',
          defaultBranch: 'main',
        },
      ]),
    );
    await withTenant(db, INST, (tx) =>
      tx.query('UPDATE repos SET disabled_at = now() WHERE id = $1', [STOREFRONT.id]),
    );
    const res = await upload(body([entry]), token());
    expect(res.statusCode).toBe(202);
    const moved = await withTenant(db, other.id, (tx) => coverageCandidates(tx, 'repo_0000000099'));
    expect(moved).toHaveLength(1);
    await withTenant(db, other.id, (tx) => tx.query('UPDATE repos SET disabled_at = now()'));
    await withTenant(db, INST, (tx) =>
      tx.query('UPDATE repos SET disabled_at = NULL WHERE id = $1', [STOREFRONT.id]),
    );
    expect((await upload(body([entry]), token())).statusCode).toBe(202);
  });

  it('S06 says all until enforcement is on, then selects the prediction’s files; pending and all otherwise', async () => {
    const pr = (n: number) => token({ ref: `refs/pull/${n}/merge` });
    const off = await selected(482, HEAD_482, pr(482));
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({
      mode: 'all',
      reason: expect.stringMatching(/off/),
      files: [],
      command: null,
    });

    await withTenant(db, INST, (tx) =>
      tx.query(
        `UPDATE repos SET settings = COALESCE(settings, '{}'::jsonb) || '{"enforceTestSelection": true}'::jsonb WHERE id = $1`,
        [STOREFRONT.id],
      ),
    );
    const on = await selected(482, HEAD_482, pr(482));
    expect(on.json()).toEqual({
      mode: 'selected',
      reason: 'enforced: 5 of 412 test files',
      runner: 'vitest',
      command:
        'pnpm vitest run src/billing/__tests__/invoice.test.ts src/api/__tests__/checkout.test.ts src/cart/__tests__/totals.test.ts src/billing/__tests__/refunds.test.ts src/subscriptions/__tests__/proration.test.ts',
      files: [
        'src/api/__tests__/checkout.test.ts',
        'src/billing/__tests__/invoice.test.ts',
        'src/billing/__tests__/refunds.test.ts',
        'src/cart/__tests__/totals.test.ts',
        'src/subscriptions/__tests__/proration.test.ts',
      ],
    });
    // Another head of the same PR has no analysis yet.
    expect((await selected(482, 'e'.repeat(40), pr(482))).json()).toMatchObject({
      mode: 'pending',
    });
    const head = (n: number) =>
      withTenant(db, INST, (tx) =>
        tx.query<{ head_sha: string }>(
          'SELECT head_sha FROM pull_requests WHERE repo_id = $1 AND number = $2',
          [STOREFRONT.id, n],
        ),
      ).then((r) => r.rows[0]!.head_sha);
    for (const [n, mode, reason] of [
      [481, 'pending', /running/],
      [480, 'pending', /queued/],
      [478, 'all', /failed/],
      [474, 'all', /partial/],
      [471, 'all', /budget/],
    ] as const) {
      const r = await selected(n, await head(n), pr(n));
      expect(r.json(), String(n)).toMatchObject({ mode, reason: expect.stringMatching(reason) });
    }

    // The gate: a newer completed backtest under 0.95 recall turns selection off again.
    await withTenant(db, INST, (tx) =>
      tx.query(
        `UPDATE backtest_runs SET metrics = jsonb_set(metrics, '{testSelection,recall}', '0.91') WHERE repo_id = $1`,
        [STOREFRONT.id],
      ),
    );
    expect((await selected(482, HEAD_482, pr(482))).json()).toMatchObject({
      mode: 'all',
      reason: 'gate not met: Test-selection recall 0.91 < 0.95',
    });
  });

  it('S06 refuses a token from another PR, a push run, another repository, and bad queries', async () => {
    expect((await selected(482, HEAD_482, token({ ref: 'refs/pull/481/merge' }))).statusCode).toBe(
      404,
    );
    expect((await selected(482, HEAD_482, token())).statusCode).toBe(404);
    expect(
      (await selected(482, HEAD_482, token({ ref: 'refs/pull/482/merge', eventName: 'push' })))
        .statusCode,
    ).toBe(404);
    expect(
      (await selected(482, HEAD_482, token({ ref: 'refs/pull/482/merge', repositoryId: 5 })))
        .statusCode,
    ).toBe(404);
    expect((await selected(0, HEAD_482, token({ ref: 'refs/pull/0/merge' }))).statusCode).toBe(422);
    expect((await selected(482, 'HEAD', token({ ref: 'refs/pull/482/merge' }))).statusCode).toBe(
      422,
    );
    expect(
      (await app.inject({ method: 'GET', url: `/actions/selected-tests?pr=482&sha=${HEAD_482}` }))
        .statusCode,
    ).toBe(401);
  });

  it('rate-limits per repository per hour', async () => {
    clock = new Date('2026-12-11T00:00:00Z');
    const t = token({ ref: 'refs/pull/482/merge' });
    let last = { statusCode: 0, headers: {} as Record<string, unknown> };
    for (let i = 0; i <= ACTIONS_RATE_LIMITS.S06; i++) last = await selected(482, HEAD_482, t);
    expect(last.statusCode).toBe(429);
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    clock = new Date('2026-12-11T01:00:01Z');
    expect((await selected(482, HEAD_482, token({ ref: 'refs/pull/482/merge' }))).statusCode).toBe(
      200,
    );
  });
});
