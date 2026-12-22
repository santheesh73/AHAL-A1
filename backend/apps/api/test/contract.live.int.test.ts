// B7 acceptance: every mock state of E01–E16 replayed against the live handlers on the seeded mock world (Postgres 16,
// fake GitHub). Entity endpoints must deep-equal their fixtures (the live UI shows what the mock UI showed); computed
// ones (E07, E14 `live`) must validate and hold their invariants. Plus the authorisation matrix for every endpoint and
// the flows the fixtures cannot show: pagination, ETag/304, If-Match, the undo window and the rate limit.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BacktestSchema,
  endpoints,
  fullPath,
  validateMock,
  type EndpointDef,
  type MockEnvelope,
  userIdOf,
} from '@ahal/contracts';
import {
  addRepos,
  forgetCommentId,
  registerInstallation,
  setCommentId,
  withTenant,
} from '@ahal/db';
import { insertBacktest, MOCK_WORLD, mockBody, seedMockWorld } from '@ahal/db/mock-world';

import { permissionKey } from '../src/auth/visibility.js';
import { SAMPLE_BODIES, SAMPLE_QUERIES, samplePath } from './helpers.js';
import { startLiveHarness, type LiveHarness, type Session } from './live-harness.js';
import { MOCK_LOGIN, OUTSIDER, useMockWorld } from './mock-world-github.js';

const require = createRequire(import.meta.url);
const fixture = (id: string, state: string): MockEnvelope =>
  JSON.parse(
    readFileSync(require.resolve(`@ahal/contracts/mocks/${id}/${state}.json`), 'utf8'),
  ) as MockEnvelope;
const endpoint = (id: string): EndpointDef => endpoints.find((e) => e.id === id)!;

const STOREFRONT = 'repo_01JD8Y6Q3W';
const BILLING = 'repo_01JD8Y7R5X';
const DOCS = 'repo_01JD8Y8S6Y';
const MOBILE = 'repo_01JD8Y9T7Z';
const USER_ID = MOCK_WORLD.user.id;
const at = (iso: string) => new Date(iso);

describe('E01–E16 live against the mock world', () => {
  let h: LiveHarness;
  let me: Session;
  const checked = new Set<string>();

  /** Validates a live response against the endpoint's schema for its status, and records the state as replayed. */
  function conforms(id: string, state: string, res: LightMyRequestResponse) {
    const body = res.body.length > 0 ? res.json<unknown>() : undefined;
    const result = validateMock(endpoint(id), {
      status: res.statusCode,
      ...(body === undefined ? {} : { body }),
    });
    expect(result.ok ? [] : result.errors, `${id}/${state}: ${res.body.slice(0, 300)}`).toEqual([]);
    expect(res.statusCode, `${id}/${state}`).toBe(fixture(id, state).status);
    checked.add(`${id}/${state}`);
    return body as Record<string, unknown>;
  }

  const send = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    s: Session | null,
    extra: { payload?: object; headers?: Record<string, string> } = {},
  ) =>
    h.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(s ? { cookie: s.cookie } : {}),
        ...(s && method !== 'GET' ? { 'x-csrf-token': s.csrf } : {}),
        ...extra.headers,
      },
      ...(extra.payload ? { payload: extra.payload } : {}),
    });
  const get = (url: string, s: Session | null = me, headers?: Record<string, string>) =>
    send('GET', url, s, headers ? { headers } : {});

  /** Changes what the mock user may see on GitHub (and drops their cached permissions). */
  async function access(overrides: Parameters<typeof useMockWorld>[1] = {}) {
    useMockWorld(h.github, overrides);
    await h.cache.del(permissionKey(USER_ID));
  }

  beforeAll(async () => {
    h = await startLiveHarness({ start: at('2026-11-29T10:00:00Z') });
    await seedMockWorld(h.db);
    useMockWorld(h.github);
    me = await h.login(MOCK_LOGIN);
  }, 180_000);
  afterAll(async () => {
    await h?.close();
  });

  // ── Auth and session ──────────────────────────────────────────────────

  it('E01/E02/E03 default', async () => {
    const start = await h.app.inject({ url: '/api/v1/auth/github/login' });
    conforms('E01', 'default', start);
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const done = await h.app.inject({
      url: `/api/v1/auth/github/callback?code=${h.github.issueCode(MOCK_LOGIN)}&state=${state}`,
      headers: { cookie: String(start.headers['set-cookie']).split(';')[0]! },
    });
    conforms('E02', 'default', done);
    expect(done.headers.location).toBe('http://localhost:5173/repos');
    const other = await h.login(MOCK_LOGIN);
    conforms('E03', 'default', await send('POST', '/auth/logout', other));
  });

  it('E04 default and no-installations', async () => {
    const body = conforms('E04', 'default', await get('/me'));
    expect({ ...body, csrfToken: undefined }).toEqual({
      ...(fixture('E04', 'default').body as object),
      csrfToken: undefined,
    });
    await access({ [STOREFRONT]: null, [BILLING]: null, [DOCS]: null });
    const none = conforms('E04', 'no-installations', await get('/me'));
    expect({ ...none, csrfToken: undefined }).toEqual({
      ...(fixture('E04', 'no-installations').body as object),
      csrfToken: undefined,
    });
    await access();
  });

  // ── Repos ─────────────────────────────────────────────────────────────

  it('E05 default, empty, low-history', async () => {
    expect(conforms('E05', 'default', await get('/repos'))).toEqual(fixture('E05', 'default').body);
    expect(conforms('E05', 'empty', await get('/repos?q=no-such-repo'))).toEqual(
      fixture('E05', 'empty').body,
    );
    expect(conforms('E05', 'low-history', await get('/repos?q=docs'))).toEqual(
      fixture('E05', 'low-history').body,
    );
  });

  it('E05 backfilling and backfill-failed', async () => {
    await access({ [STOREFRONT]: null, [DOCS]: null, [MOBILE]: 'admin' });
    expect(conforms('E05', 'backfilling', await get('/repos'))).toEqual(
      fixture('E05', 'backfilling').body,
    );
    await withTenant(h.db, MOCK_WORLD.installation.id, (tx) =>
      tx.query(
        `UPDATE repos SET backfill_status = 'failed', backfill_progress = 0.37,
           backfill_started_at = '2026-11-29T08:00:00Z', last_activity_at = '2026-11-29T08:15:00Z',
           backfill_error = 'git clone timed out after 15 minutes; AHAL will retry automatically'
         WHERE id = $1`,
        [MOBILE],
      ),
    );
    await access({ [BILLING]: null, [DOCS]: null, [MOBILE]: 'admin' });
    expect(conforms('E05', 'backfill-failed', await get('/repos'))).toEqual(
      fixture('E05', 'backfill-failed').body,
    );
    await access();
  });

  it('E06 default', async () => {
    expect(conforms('E06', 'default', await get(`/repos/${STOREFRONT}`))).toEqual(
      fixture('E06', 'default').body,
    );
  });

  it('E07 default, backfilling, no-data: computed from stored predictions', async () => {
    const o = conforms('E07', 'default', await get(`/repos/${STOREFRONT}/overview`)) as {
      predictions: { total: number; byBand: Record<string, number> };
      generatedAt: string;
      accuracy: unknown;
      ciMinutesSaved: unknown;
      dismissalRate: number | null;
      riskTrend: unknown[];
    };
    // Storefront's stored predictions: 9 (7 fixture reports, #463's and #482's earlier push).
    expect(o.predictions.total).toBe(9);
    expect(o.predictions.byBand).toEqual({ low: 2, medium: 4, high: 3 });
    expect(o.generatedAt).toBe('2026-11-29T10:00:00Z');
    expect(o.accuracy).toEqual({
      recallAt25: 0.64,
      calibrated: false,
      backtestRunId: 'bt_01JD9A0F7H',
    });
    expect(o.ciMinutesSaved).toBeNull();
    expect(o.dismissalRate).toBe(0);
    expect(o.riskTrend).toHaveLength(5);
    const backfilling = conforms('E07', 'backfilling', await get(`/repos/${BILLING}/overview`));
    expect(backfilling).toMatchObject({
      predictions: { total: 0 },
      dismissalRate: null,
      accuracy: { recallAt25: null, backtestRunId: null },
    });
    conforms('E07', 'no-data', await get(`/repos/${BILLING}/overview?window=7d`));
  });

  // ── Pull requests ─────────────────────────────────────────────────────

  it('E08 default, mixed-status, empty', async () => {
    expect(
      conforms('E08', 'default', await get(`/repos/${STOREFRONT}/prs?state=all&limit=12`)),
    ).toEqual(fixture('E08', 'default').body);
    expect(
      conforms(
        'E08',
        'mixed-status',
        await get(`/repos/${STOREFRONT}/prs?status=running,queued,failed,partial,over_budget`),
      ),
    ).toEqual(fixture('E08', 'mixed-status').body);
    expect(
      conforms('E08', 'empty', await get(`/repos/${STOREFRONT}/prs?q=nothing-matches`)),
    ).toEqual(fixture('E08', 'empty').body);
  });

  it('E08 pages without gaps or duplicates, by update time and by risk', async () => {
    for (const sort of ['updated', 'risk']) {
      const all = (await get(`/repos/${STOREFRONT}/prs?state=all&sort=${sort}&limit=100`)).json<{
        data: { id: string; latestAnalysis: { score: number | null } | null }[];
      }>().data;
      const paged: string[] = [];
      let cursor: string | null = null;
      do {
        const page: { data: { id: string }[]; nextCursor: string | null } = (
          await get(
            `/repos/${STOREFRONT}/prs?state=all&sort=${sort}&limit=4${cursor ? `&cursor=${cursor}` : ''}`,
          )
        ).json();
        paged.push(...page.data.map((p) => p.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(paged).toEqual(all.map((p) => p.id));
      expect(new Set(paged).size).toBe(15);
      if (sort === 'risk') {
        const scores = all.map((p) => p.latestAnalysis?.score ?? -1);
        expect([...scores].sort((a, b) => b - a)).toEqual(scores);
      }
    }
    const bad = await get(`/repos/${STOREFRONT}/prs?cursor=not-a-cursor`);
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ code: 'validation_failed' });
  });

  it('E09 default', async () => {
    expect(conforms('E09', 'default', await get(`/repos/${STOREFRONT}/prs/482`))).toEqual(
      fixture('E09', 'default').body,
    );
    // Unknown, and beyond Postgres' integer (then bigint-safe) range.
    for (const n of ['9999', '99999999999', String(Number.MAX_SAFE_INTEGER)])
      expect((await get(`/repos/${STOREFRONT}/prs/${n}`)).statusCode, n).toBe(404);
  });

  // ── Predictions ───────────────────────────────────────────────────────

  it.each([
    'high',
    'low-history',
    'low',
    'medium',
    'over-budget',
    'partial',
    'with-summary',
    'zero-unresolved',
  ])('E10 %s', async (state) => {
    const expected = fixture('E10', state).body as { id: string };
    expect(conforms('E10', state, await get(`/predictions/${expected.id}`))).toEqual(expected);
  });

  it('E10 shows the PR comment once it is posted, and its ETag changes with it', async () => {
    const low = fixture('E10', 'low').body as { id: string; prId: string; prNumber: number };
    const url = `/predictions/${low.id}`;
    const before = await get(url);
    expect(before.json()).toMatchObject({ commentUrl: null });
    const etag = before.headers.etag as string;
    const COMMENT = 2_718_282_399;
    await withTenant(h.db, MOCK_WORLD.installation.id, (tx) => setCommentId(tx, low.prId, COMMENT));
    const after = await get(url, me, { 'if-none-match': etag });
    expect(after.statusCode).toBe(200);
    expect(after.json()).toEqual({
      ...low,
      commentUrl: `https://github.com/team-ragnarok/storefront/pull/${low.prNumber}#issuecomment-2718282399`,
    });
    await withTenant(h.db, MOCK_WORLD.installation.id, (tx) =>
      forgetCommentId(tx, low.prId, COMMENT),
    );
    expect((await get(url, me, { 'if-none-match': etag })).statusCode).toBe(304);
  });

  it('E11 small, large, truncated', async () => {
    expect(conforms('E11', 'small', await get('/predictions/pred_01JDA1P9Q8/graph'))).toEqual(
      fixture('E11', 'small').body,
    );
    expect(conforms('E11', 'large', await get('/predictions/pred_01JDAAB3C4/graph'))).toEqual(
      fixture('E11', 'large').body,
    );
    const t = conforms(
      'E11',
      'truncated',
      await get('/predictions/pred_01JDAAB3C4/graph?limit=50'),
    );
    expect(t).toMatchObject({ totalNodes: 500, truncated: true });
    expect((t.nodes as unknown[]).length).toBe(50);
    const shallow = (await get('/predictions/pred_01JDA1P9Q8/graph?depth=1&source=STATIC')).json<{
      nodes: { depth: number; source: string; isChanged: boolean }[];
    }>();
    expect(shallow.nodes.every((n) => n.isChanged || (n.depth <= 1 && n.source === 'STATIC'))).toBe(
      true,
    );
    expect((await get('/predictions/pred_01JDA1P9Q8/graph?depth=9')).statusCode).toBe(422);
  });

  // ── Dismissals ────────────────────────────────────────────────────────

  it('E12 created and conflict, E10 reflects it, E13 default', async () => {
    h.clock.now = at('2026-11-29T10:02:11Z');
    const url = '/predictions/pred_01JDA1P9Q8/items/item_01JDA1PA01/dismissals';
    const before = await get('/predictions/pred_01JDA1P9Q8');
    const created = conforms(
      'E12',
      'created',
      await send('POST', url, me, { payload: SAMPLE_BODIES.E12 as object }),
    );
    expect(created.id).toMatch(/^dis_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect({ ...created, id: undefined }).toEqual({
      ...(fixture('E12', 'created').body as object),
      id: undefined,
    });
    const conflict = conforms(
      'E12',
      'conflict',
      await send('POST', url, me, { payload: SAMPLE_BODIES.E12 as object }),
    );
    expect(conflict).toMatchObject({ code: 'conflict', existingDismissalId: created.id });

    // E10 shows the caller's dismissal, and its ETag changes with it.
    const after = await get('/predictions/pred_01JDA1P9Q8');
    const item = after
      .json<{ items: { id: string; dismissed: unknown }[] }>()
      .items.find((i) => i.id === 'item_01JDA1PA01');
    expect(item?.dismissed).toEqual({ dismissalId: created.id, reason: 'dynamic_dispatch' });
    expect(after.headers.etag).not.toBe(before.headers.etag);

    conforms('E13', 'default', await send('DELETE', `/dismissals/${String(created.id)}`, me));
    expect((await send('DELETE', `/dismissals/${String(created.id)}`, me)).statusCode).toBe(404);
    expect((await get('/predictions/pred_01JDA1P9Q8')).headers.etag).toBe(before.headers.etag);
  });

  it('E12 checks the item and the note; E13 checks the author and the 24-hour window', async () => {
    const base = '/predictions/pred_01JDA1P9Q8/items';
    expect(
      (
        await send('POST', `${base}/item_0000000000/dismissals`, me, {
          payload: { reason: 'test_only' },
        })
      ).statusCode,
    ).toBe(404);
    const noNote = await send('POST', `${base}/item_01JDA1PA01/dismissals`, me, {
      payload: { reason: 'other' },
    });
    expect(noNote.statusCode).toBe(422);
    const d = (
      await send('POST', `${base}/item_01JDA1PA01/dismissals`, me, {
        payload: { reason: 'test_only' },
      })
    ).json<{ id: string }>();
    // Another user who can see the repository cannot undo it.
    h.github.installations[0]!.repos[0]!.access[OUTSIDER] = 'read';
    const outsider = await h.login(OUTSIDER);
    const forbidden = await send('DELETE', `/dismissals/${d.id}`, outsider);
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ code: 'forbidden' });
    delete h.github.installations[0]!.repos[0]!.access[OUTSIDER];
    await h.cache.del(permissionKey(userIdOf(9_999_999)));
    h.advance(24 * 3600_000 + 1_000);
    const expired = await send('DELETE', `/dismissals/${d.id}`, me);
    expect(expired.statusCode).toBe(410);
    expect(expired.json()).toMatchObject({ code: 'undo_window_expired' });
    h.clock.now = at('2026-11-29T10:00:00Z');
  });

  // ── Accuracy and settings ─────────────────────────────────────────────

  it('E14 default and no-backtest', async () => {
    const def = fixture('E14', 'default').body as Record<string, unknown>;
    const a = conforms('E14', 'default', await get(`/repos/${STOREFRONT}/accuracy`));
    expect(a.backtest).toEqual(def.backtest);
    expect(a.gates).toEqual(def.gates);
    const live = a.live as {
      dismissalRateByWeek: { weekStart: string }[];
      unresolvedRateByWeek: unknown[];
    };
    expect(live.dismissalRateByWeek.map((w) => w.weekStart)).toEqual(['2026-11-23']);
    expect(live.unresolvedRateByWeek).toHaveLength(1);
    const none = conforms('E14', 'no-backtest', await get(`/repos/${DOCS}/accuracy`));
    expect({ backtest: none.backtest, gates: none.gates }).toEqual({
      backtest: null,
      gates: (fixture('E14', 'no-backtest').body as Record<string, unknown>).gates,
    });
  });

  it('E15 default and non-admin', async () => {
    const res = await get(`/repos/${STOREFRONT}/settings`);
    expect(conforms('E15', 'default', res)).toEqual(fixture('E15', 'default').body);
    expect(res.headers.etag).toMatch(/^"[\w-]{27}\.[\w-]{27}"$/);
    // Usage moves on its own: a revalidation sees it (200, new ETag) while the settings version stays.
    const usage = (ms: number) =>
      withTenant(h.db, MOCK_WORLD.installation.id, (tx) =>
        tx.query('UPDATE repo_usage SET compute_ms = compute_ms + $2 WHERE repo_id = $1', [
          STOREFRONT,
          ms,
        ]),
      );
    await usage(60_000);
    const moved = await get(`/repos/${STOREFRONT}/settings`, me, {
      'if-none-match': res.headers.etag as string,
    });
    expect(moved.statusCode).toBe(200);
    const version = (t: unknown) => String(t).split('.')[0];
    expect(version(moved.headers.etag)).toBe(version(res.headers.etag));
    expect(moved.headers.etag).not.toBe(res.headers.etag);
    await usage(-60_000);
    expect(conforms('E15', 'non-admin', await get(`/repos/${BILLING}/settings`))).toEqual(
      fixture('E15', 'non-admin').body,
    );
  });

  it('E16 default (If-Match), then 412 on a stale ETag; non-admin 403; validation 422', async () => {
    h.clock.now = at('2026-11-29T10:05:00Z');
    const etag = (await get(`/repos/${STOREFRONT}/settings`)).headers.etag as string;
    const patch = {
      mode: 'required_high',
      commentThreshold: 40,
      llmSummary: true,
      budget: { llmTokensPerMonth: 200_000 },
    };
    const res = await send('PATCH', `/repos/${STOREFRONT}/settings`, me, {
      payload: patch,
      headers: { 'if-match': etag },
    });
    expect(conforms('E16', 'default', res)).toEqual(fixture('E16', 'default').body);
    expect(res.headers.etag).not.toBe(etag);
    const stale = await send('PATCH', `/repos/${STOREFRONT}/settings`, me, {
      payload: { commentThreshold: 50 },
      headers: { 'if-match': etag },
    });
    expect(stale.statusCode).toBe(412);
    expect(stale.json()).toMatchObject({ code: 'precondition_failed' });
    const { rows } = await h.db.pool.query<{ actor: string; action: string; target: string }>(
      `SELECT actor, action, target FROM audit_log WHERE target = $1`,
      [STOREFRONT],
    );
    expect(rows).toEqual([
      {
        actor: USER_ID,
        action: 'settings.update:budget,commentThreshold,llmSummary,mode',
        target: STOREFRONT,
      },
    ]);

    const nonAdmin = await send('PATCH', `/repos/${BILLING}/settings`, me, {
      payload: { commentThreshold: 50 },
    });
    expect(nonAdmin.statusCode).toBe(403);
    expect(nonAdmin.json()).toMatchObject({ code: 'forbidden' });
    for (const payload of [
      { repoId: STOREFRONT },
      { usage: {} },
      { unknown: 1 },
      { commentThreshold: 101 },
      {},
    ])
      expect(
        (await send('PATCH', `/repos/${STOREFRONT}/settings`, me, { payload })).statusCode,
        JSON.stringify(payload),
      ).toBe(422);
    // llmSummary must end up with a token budget.
    const zero = await send('PATCH', `/repos/${STOREFRONT}/settings`, me, {
      payload: { budget: { llmTokensPerMonth: 0 } },
    });
    expect(zero.statusCode).toBe(422);
    h.clock.now = at('2026-11-29T10:00:00Z');
  });

  it('E14 not-eligible and E16 gate-not-met', async () => {
    const notEligible = BacktestSchema.parse(
      (fixture('E14', 'not-eligible').body as { backtest: unknown }).backtest,
    );
    await withTenant(h.db, MOCK_WORLD.installation.id, (tx) =>
      insertBacktest(tx, STOREFRONT, notEligible),
    );
    const a = conforms('E14', 'not-eligible', await get(`/repos/${STOREFRONT}/accuracy`));
    const fx = fixture('E14', 'not-eligible').body as Record<string, unknown>;
    expect({ backtest: a.backtest, gates: a.gates }).toEqual({
      backtest: fx.backtest,
      gates: fx.gates,
    });
    const res = await send('PATCH', `/repos/${STOREFRONT}/settings`, me, {
      payload: { enforceTestSelection: true },
    });
    const body = conforms('E16', 'gate-not-met', res);
    expect(body.detail).toBe((fixture('E16', 'gate-not-met').body as { detail: string }).detail);
    const eligible = BacktestSchema.parse(
      (mockBody('E14', 'default') as { backtest: unknown }).backtest,
    );
    await withTenant(h.db, MOCK_WORLD.installation.id, (tx) =>
      insertBacktest(tx, STOREFRONT, eligible),
    );
  });

  // ── Cross-cutting ─────────────────────────────────────────────────────

  it('answers 304 to a matching If-None-Match, with private no-cache', async () => {
    const first = await get(`/repos/${STOREFRONT}`);
    expect(first.headers['cache-control']).toBe('private, no-cache');
    const etag = first.headers.etag as string;
    const again = await get(`/repos/${STOREFRONT}`, me, { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect((await get(`/repos/${STOREFRONT}`, me, { 'if-none-match': '"other"' })).statusCode).toBe(
      200,
    );
  });

  it('authorisation: 401 without a session, 404 without access, 403 without CSRF', async () => {
    // An outsider with their own installation: a real session and tenant, none of the mock world.
    await registerInstallation(h.db, {
      id: 'inst_0000000002',
      githubInstallationId: 2,
      accountLogin: 'elsewhere',
    });
    await withTenant(h.db, 'inst_0000000002', (tx) =>
      addRepos(tx, [
        {
          id: 'repo_0000000002',
          githubRepoId: 2,
          fullName: 'elsewhere/app',
          defaultBranch: 'main',
        },
      ]),
    );
    h.github.installations.push({
      id: 2,
      accountLogin: 'elsewhere',
      accountType: 'Organization',
      repos: [{ id: 2, fullName: 'elsewhere/app', access: { [OUTSIDER]: 'admin' } }],
    });
    const outsider = await h.login(OUTSIDER);
    const live = endpoints.filter((e) => e.mount === 'api' && e.auth !== 'none');
    for (const e of live) {
      const url = samplePath(fullPath(e)) + (SAMPLE_QUERIES[e.id] ?? '');
      const payload = SAMPLE_BODIES[e.id] as object | undefined;
      const call = (headers: Record<string, string>) =>
        h.app.inject({ method: e.method, url, headers, ...(payload ? { payload } : {}) });
      const anon = await call({});
      expect(anon.statusCode, `${e.id} without a session`).toBe(401);
      expect(anon.json(), e.id).toMatchObject({ code: 'unauthenticated' });
      if (e.method !== 'GET') {
        const noCsrf = await call({ cookie: outsider.cookie });
        expect(noCsrf.statusCode, `${e.id} without CSRF`).toBe(403);
        expect(noCsrf.json(), e.id).toMatchObject({ code: 'csrf_failed' });
      }
      if (['E03', 'E04', 'E05'].includes(e.id)) continue; // not scoped to one repository
      const denied = await call({ cookie: outsider.cookie, 'x-csrf-token': outsider.csrf });
      expect(denied.statusCode, `${e.id} without access`).toBe(404);
      // A malformed ID: the same answer as an unknown one, after the same session and CSRF checks.
      if (e.path.includes('{')) {
        const malformed = url.replace(/(repo|pred|dis)_\w+/, 'abc');
        const ask = (headers: Record<string, string>) =>
          h.app.inject({
            method: e.method,
            url: malformed,
            headers,
            ...(payload ? { payload } : {}),
          });
        expect((await ask({})).statusCode, `${e.id} malformed, no session`).toBe(401);
        const res = await ask({ cookie: outsider.cookie, 'x-csrf-token': outsider.csrf });
        expect(res.statusCode, `${e.id} malformed`).toBe(404);
        expect(res.json<{ detail: string }>().detail).toBe(
          denied.json<{ detail: string }>().detail,
        );
      }
      expect(denied.json(), e.id).toMatchObject({ code: 'not_found' });
    }
    // The outsider's own world is fine; the mock world is invisible.
    expect(
      (await get('/repos', outsider)).json<{ data: { id: string }[] }>().data.map((r) => r.id),
    ).toEqual(['repo_0000000002']);
  });

  it('authorisation within one installation: a repo the user cannot read is 404, its neighbours are not', async () => {
    // mobile-app is in the mock user's installation, but the user has no access to it.
    for (const path of ['', '/overview', '/prs', '/prs/1', '/accuracy', '/settings'])
      expect((await get(`/repos/${MOBILE}${path}`)).statusCode, path).toBe(404);
    // Taking storefront away hides its predictions too; billing stays visible.
    await access({ [STOREFRONT]: null });
    expect((await get('/predictions/pred_01JDA1P9Q8')).statusCode).toBe(404);
    expect((await get(`/repos/${STOREFRONT}`)).statusCode).toBe(404);
    expect((await get(`/repos/${BILLING}`)).statusCode).toBe(200);
    await access();
    expect((await get('/predictions/pred_01JDA1P9Q8')).statusCode).toBe(200);
  });

  it('rate-limits to 600 requests a minute', async () => {
    let last = 0;
    for (let i = 0; i < 601; i++)
      last = (await h.app.inject({ url: '/api/v1/me', remoteAddress: '10.9.9.9' })).statusCode;
    expect(last).toBe(429);
  });

  it('replayed every mock state', () => {
    const states = endpoints
      .filter((e) => e.mount === 'api')
      .flatMap((e) => e.mockStates.map((s) => `${e.id}/${s}`));
    expect(states.filter((s) => !checked.has(s))).toEqual([]);
  });
});
