import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GraphResponseSchema, PredictionReportSchema } from '@ahal/contracts';

import {
  activeInstallations,
  addRepos,
  applySettingsPatch,
  createDb,
  createDismissal,
  createSession,
  deleteExpiredSessions,
  deleteSession,
  dismissalById,
  findSession,
  listPullRequests,
  locateObject,
  migrate,
  predictionHasItem,
  predictionHistory,
  predictionStats,
  pullRequestByNumber,
  registerInstallation,
  reposByGithubIds,
  repoSettings,
  savePrediction,
  setAnalysis,
  setBackfillState,
  setRepoBackfill,
  tierForCount,
  touchSession,
  undoDismissal,
  upsertPullRequest,
  upsertUser,
  userDismissals,
  withTenant,
  writeRepoSettings,
  SETTINGS_DEFAULTS,
  type DbClient,
} from './index.js';

const MOCKS = join(import.meta.dirname, '../../../../shared/contracts/mocks');
const mock = (p: string) =>
  (JSON.parse(readFileSync(join(MOCKS, p), 'utf8')) as { body: unknown }).body;
const report = PredictionReportSchema.parse(mock('E10/high.json'));
const graph = GraphResponseSchema.parse(mock('E11/small.json'));

const INST = {
  id: 'inst_000000002A',
  githubInstallationId: 77,
  accountLogin: 'team-ragnarok',
  accountType: 'organization' as const,
};
const REPO = {
  id: report.repoId,
  githubRepoId: 812345678,
  fullName: 'team-ragnarok/storefront',
  defaultBranch: 'main',
  private: true,
};
const meta = (n: number) => ({
  title: `Change ${n}`,
  url: `https://github.com/team-ragnarok/storefront/pull/${n}`,
  authorLogin: n % 2 ? 'riya-dev' : 'sam',
  authorAvatarUrl: 'https://avatars.githubusercontent.com/u/1',
  baseRef: 'main',
});
const sha = (n: number) => n.toString(16).padStart(40, '0');

describe('dashboard and session stores against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
    await migrate(client);
    await registerInstallation(client, INST);
    await withTenant(client, INST.id, (tx) => addRepos(tx, [REPO]));
  });
  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('shows repositories with tier, privacy and the backfill lifecycle', async () => {
    expect(await activeInstallations(client, [77, 999])).toEqual([
      {
        id: INST.id,
        githubInstallationId: 77,
        accountLogin: 'team-ragnarok',
        accountType: 'organization',
        suspended: false,
      },
    ]);
    await withTenant(client, INST.id, async (tx) => {
      let [r] = await reposByGithubIds(tx, [REPO.githubRepoId]);
      expect(r).toMatchObject({
        id: REPO.id,
        private: true,
        tier: 'low_history',
        backfill: { status: 'pending', progress: 0, startedAt: null },
      });
      await setBackfillState(tx, REPO.id, {
        status: 'running',
        at: new Date('2026-12-01T08:00:00Z'),
      });
      await setBackfillState(tx, REPO.id, { status: 'progress', progress: 0.42 });
      [r] = await reposByGithubIds(tx, [REPO.githubRepoId]);
      expect(r!.backfill).toEqual({
        status: 'running',
        progress: 0.42,
        startedAt: '2026-12-01T08:00:00Z',
        completedAt: null,
        error: null,
      });
      await setBackfillState(tx, REPO.id, {
        status: 'failed',
        at: new Date(),
        error: 'clone timed out',
      });
      [r] = await reposByGithubIds(tx, [REPO.githubRepoId]);
      expect(r!.backfill).toMatchObject({
        status: 'failed',
        progress: 0.42,
        completedAt: null,
        error: 'clone timed out',
      });
      await setBackfillState(tx, REPO.id, {
        status: 'running',
        at: new Date('2026-12-01T09:00:00Z'),
      });
      await setRepoBackfill(tx, REPO.id, { commitCount: 2400 });
      await setBackfillState(tx, REPO.id, {
        status: 'completed',
        at: new Date('2026-12-01T09:11:42Z'),
      });
      [r] = await reposByGithubIds(tx, [REPO.githubRepoId]);
      expect(r).toMatchObject({
        tier: 'full',
        backfill: {
          status: 'completed',
          progress: 1,
          error: null,
          completedAt: '2026-12-01T09:11:42Z',
        },
      });
      expect(await reposByGithubIds(tx, [1])).toEqual([]);
    });
    expect([null, 0, 499, 500, 1999, 2000].map(tierForCount)).toEqual([
      'low_history',
      'low_history',
      'low_history',
      'standard',
      'standard',
      'full',
    ]);
  });

  it('lists pull requests with filters, both sorts and gap-free cursors', async () => {
    await withTenant(client, INST.id, async (tx) => {
      for (let n = 1; n <= 7; n++)
        await upsertPullRequest(tx, {
          id: `pr_00000000${String(n).padStart(2, '0')}`,
          repoId: REPO.id,
          number: n,
          headSha: sha(n),
          // Two PRs share a timestamp: the ID breaks the tie.
          updatedAt: `2026-12-0${Math.min(n, 6)}T10:00:00Z`,
          meta: meta(n),
        });
      await setAnalysis(tx, { prId: 'pr_0000000003', headSha: sha(3), status: 'queued' });
      await setAnalysis(tx, { prId: 'pr_0000000004', headSha: sha(4), status: 'running' });
      await setAnalysis(tx, { prId: 'pr_0000000005', headSha: sha(9), status: 'superseded' });
      // PR 482 of the mock report, with its prediction.
      await upsertPullRequest(tx, {
        id: report.prId,
        repoId: REPO.id,
        number: report.prNumber,
        headSha: report.headSha,
        updatedAt: '2026-11-29T09:40:02Z',
        meta: meta(482),
      });
      await savePrediction(tx, { installationId: INST.id, report, graph, timings: {} });

      const repo = { id: REPO.id, fullName: REPO.fullName };
      const all = async (sort: 'updated' | 'risk', limit: number) => {
        const seen: string[] = [];
        let after: { key: string | number; id: string } | undefined;
        for (;;) {
          const page = await listPullRequests(tx, repo, {
            state: 'all',
            sort,
            limit,
            ...(after ? { after } : {}),
          });
          seen.push(...page.rows.map((r) => r.summary.id));
          if (!page.hasMore) return seen;
          const last = page.rows.at(-1)!;
          after = { key: last.sortKey, id: last.summary.id };
        }
      };
      const byUpdated = await all('updated', 3);
      expect(byUpdated).toEqual([
        'pr_0000000006',
        'pr_0000000007',
        'pr_0000000005',
        'pr_0000000004',
        'pr_0000000003',
        'pr_0000000002',
        'pr_0000000001',
        report.prId,
      ]);
      expect(await all('updated', 100)).toEqual(byUpdated);
      const byRisk = await all('risk', 2);
      expect(byRisk[0]).toBe(report.prId);
      expect(new Set(byRisk).size).toBe(8);

      const first = await listPullRequests(tx, repo, {
        state: 'open',
        sort: 'updated',
        limit: 100,
      });
      const pr482 = first.rows.find((r) => r.summary.number === 482)!.summary;
      expect(pr482).toMatchObject({
        title: 'Change 482',
        author: { login: 'sam' },
        baseRef: 'main',
        updatedAt: '2026-11-29T09:40:02Z',
        latestAnalysis: {
          status: 'completed',
          predictionId: report.id,
          score: report.risk.score,
          band: report.risk.band,
          itemsTotal: report.itemsTotal,
          testsSelected: report.tests.selectedCount,
          testGaps: report.testGaps.length,
          unresolved: report.unresolved.count,
          completedAt: report.createdAt,
        },
      });
      const queued = first.rows.find((r) => r.summary.number === 3)!.summary.latestAnalysis!;
      expect(queued).toMatchObject({ status: 'queued', startedAt: null, completedAt: null });
      const running = first.rows.find((r) => r.summary.number === 4)!.summary.latestAnalysis!;
      expect(running.startedAt).not.toBeNull();
      // A superseded head is not an AnalysisStatus: no analysis is shown.
      expect(first.rows.find((r) => r.summary.number === 5)!.summary.latestAnalysis).toBeNull();

      const filter = async (q: Partial<Parameters<typeof listPullRequests>[2]>) =>
        (
          await listPullRequests(tx, repo, { state: 'all', sort: 'updated', limit: 100, ...q })
        ).rows.map((r) => r.summary.number);
      expect(await filter({ bands: ['high'] })).toEqual([482]);
      expect(await filter({ statuses: ['queued', 'running'] })).toEqual([4, 3]);
      expect(await filter({ q: '#7' })).toEqual([7]);
      expect(await filter({ q: 'SAM' })).toEqual([6, 4, 2, 482]);
      expect(await filter({ q: '100%_' })).toEqual([]);

      expect(await pullRequestByNumber(tx, repo, 482)).toEqual(pr482);
      expect(await pullRequestByNumber(tx, repo, 999)).toBeNull();
      expect(await predictionHistory(tx, report.prId)).toEqual([
        {
          predictionId: report.id,
          headSha: report.headSha,
          score: report.risk.score,
          band: report.risk.band,
          calibrated: report.risk.calibrated,
          status: report.status,
          createdAt: report.createdAt,
        },
      ]);
      await tx.query(
        `UPDATE predictions SET report = jsonb_set(report, '{risk,calibrated}', to_jsonb(NOT $2::boolean))
         WHERE id = $1`,
        [report.id, report.risk.calibrated],
      );
      expect((await predictionHistory(tx, report.prId))[0]!.calibrated).toBe(
        !report.risk.calibrated,
      );
      await tx.query('UPDATE predictions SET report = $2 WHERE id = $1', [report.id, report]);
    });
    expect(await locateObject(client, report.id)).toEqual({
      installationId: INST.id,
      repoId: REPO.id,
    });
    expect(await locateObject(client, 'pred_0000000000')).toBeNull();
  });

  it('keeps one live dismissal per user and item, undoable, and counts them in the window', async () => {
    const item = report.items[0]!.id;
    await withTenant(client, INST.id, async (tx) => {
      expect(await predictionHasItem(tx, report.id, item)).toBe(true);
      expect(await predictionHasItem(tx, report.id, 'item_0000000000')).toBe(false);
      const base = {
        predictionId: report.id,
        itemId: item,
        userId: 'usr_0000000001',
        reason: 'dynamic_dispatch' as const,
        note: null,
        createdAt: new Date('2026-11-29T10:02:11Z'),
      };
      const a = await createDismissal(tx, { ...base, id: 'dis_000000000A' });
      expect(a.created).toBe(true);
      expect(await createDismissal(tx, { ...base, id: 'dis_000000000B' })).toEqual({
        created: false,
        existingId: 'dis_000000000A',
      });
      // Another user may dismiss the same item.
      expect(
        (await createDismissal(tx, { ...base, id: 'dis_000000000C', userId: 'usr_0000000002' }))
          .created,
      ).toBe(true);
      expect(await userDismissals(tx, report.id, 'usr_0000000001')).toEqual(
        new Map([[item, { dismissalId: 'dis_000000000A', reason: 'dynamic_dispatch' }]]),
      );
      // A graph node the report does not list may be dismissed (E11), but it was never "shown": not counted.
      const graphOnly = graph.nodes.find((n) => !report.items.some((i) => i.id === n.id))!.id;
      expect(await predictionHasItem(tx, report.id, graphOnly)).toBe(true);
      await createDismissal(tx, {
        ...base,
        id: 'dis_000000000F',
        itemId: graphOnly,
        userId: 'usr_0000000003',
      });
      const stats = await predictionStats(tx, REPO.id, {
        from: new Date('2026-11-01T00:00:00Z'),
        to: new Date('2026-12-01T00:00:00Z'),
      });
      expect(stats).toHaveLength(1);
      expect(stats[0]).toMatchObject({
        band: 'high',
        shownItems: report.items.length,
        dismissedItems: 1,
        unresolved: report.unresolved.count,
      });
      expect(stats[0]!.resolvedEdges).toBeGreaterThan(0);

      await undoDismissal(tx, 'dis_000000000A', new Date('2026-11-29T11:00:00Z'));
      expect((await dismissalById(tx, 'dis_000000000A'))!.undoneAt).toEqual(
        new Date('2026-11-29T11:00:00Z'),
      );
      expect((await userDismissals(tx, report.id, 'usr_0000000001')).size).toBe(0);
      // After an undo the same item can be dismissed again.
      expect((await createDismissal(tx, { ...base, id: 'dis_000000000D' })).created).toBe(true);
      await expect(
        createDismissal(tx, { ...base, id: 'dis_000000000E', userId: 'usr_3', reason: 'other' }),
      ).rejects.toThrow(/check/i);
    });
  });

  it('reads settings with defaults, writes them with who and when', async () => {
    await withTenant(client, INST.id, async (tx) => {
      const s = (await repoSettings(tx, REPO.id, '2026-12-01'))!;
      expect(s.settings).toEqual(SETTINGS_DEFAULTS);
      expect(s.updatedBy).toBeNull();
      const next = applySettingsPatch(s.settings, {
        mode: 'required_high',
        budget: { llmTokensPerMonth: 10 },
      });
      expect(next).toEqual({
        ...SETTINGS_DEFAULTS,
        mode: 'required_high',
        budget: { computeMinutesPerMonth: 600, llmTokensPerMonth: 10 },
      });
      await writeRepoSettings(tx, REPO.id, {
        settings: next,
        at: new Date('2026-12-02T08:00:00Z'),
        by: 'shreekumar-b',
      });
      const after = (await repoSettings(tx, REPO.id, '2026-12-01'))!;
      expect(after).toMatchObject({ settings: next, updatedBy: 'shreekumar-b' });
      expect(after.updatedAt).toEqual(new Date('2026-12-02T08:00:00Z'));
      expect(await repoSettings(tx, 'repo_0000000000', '2026-12-01')).toBeNull();
    });
  });

  it('stores sessions by hash, slides and expires them', async () => {
    const user = {
      id: 'usr_0000000001',
      githubUserId: 1234567,
      login: 'shreekumar-b',
      name: 'Shreekumar B',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1234567',
    };
    expect(await upsertUser(client, user)).toBe('usr_0000000001');
    // A returning user keeps their ID; the profile is refreshed.
    expect(await upsertUser(client, { ...user, id: 'usr_0000000002', name: null })).toBe(
      'usr_0000000001',
    );
    await upsertUser(client, user);
    const now = new Date('2026-12-01T10:00:00Z');
    await createSession(client, {
      idHash: 'h1',
      userId: 'usr_0000000001',
      csrfToken: 'c'.repeat(32),
      githubToken: 'enc:token',
      githubTokenExpiresAt: null,
      githubRefreshToken: null,
      githubRefreshExpiresAt: null,
      expiresAt: new Date('2026-12-15T10:00:00Z'),
      now,
    });
    const s = (await findSession(client, 'h1', now))!;
    expect(s.user).toMatchObject({
      login: 'shreekumar-b',
      githubUserId: 1234567,
      name: 'Shreekumar B',
    });
    expect(s.githubToken).toBe('enc:token');
    expect(await findSession(client, 'h1', new Date('2026-12-15T10:00:00Z'))).toBeNull();
    await touchSession(client, 'h1', { now, expiresAt: new Date('2026-12-20T10:00:00Z') });
    expect(await findSession(client, 'h1', new Date('2026-12-16T10:00:00Z'))).not.toBeNull();
    expect(await deleteExpiredSessions(client, new Date('2026-12-21T00:00:00Z'))).toBe(1);
    expect(await findSession(client, 'h1', now)).toBeNull();
    await deleteSession(client, 'missing');
  });
});
