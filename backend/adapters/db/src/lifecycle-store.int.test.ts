// B9 data lifecycle against Postgres 16: deletion with a tombstone (and a reinstall racing it), and retention
// boundaries at 12 and 24 months.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GraphResponseSchema, PredictionReportSchema } from '@ahal/contracts';

import {
  addRepos,
  applyRetention,
  createDb,
  createDismissal,
  dueDeletions,
  findInstallation,
  indexObject,
  lastLifecycleSuccess,
  migrate,
  migrateAllTenants,
  purgeInstallation,
  retiredRepoIds,
  PURGED_LOGIN,
  recordLifecycleRun,
  registerInstallation,
  requestDeletion,
  saveCiRun,
  saveCoverageUpload,
  savePrediction,
  saveSnapshot,
  scheduleDeletion,
  tenantSchemaName,
  upsertPullRequest,
  withTenant,
  writeAudit,
  type DbClient,
  type TenantTx,
} from './index.js';

const MOCKS = join(import.meta.dirname, '../../../../shared/contracts/mocks');
const mock = (p: string) =>
  (JSON.parse(readFileSync(join(MOCKS, p), 'utf8')) as { body: unknown }).body;
const base = PredictionReportSchema.parse(mock('E10/high.json'));
const graph0 = GraphResponseSchema.parse(mock('E11/small.json'));
const NOW = new Date('2026-12-10T12:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

const REPO = { id: base.repoId, githubRepoId: 8, fullName: 'acme/shop', defaultBranch: 'main' };
const PR = { id: base.prId, repoId: base.repoId, number: base.prNumber };

async function seedTenant(client: DbClient, instId: string) {
  await withTenant(client, instId, async (tx) => {
    await addRepos(tx, [REPO]);
    await upsertPullRequest(tx, {
      ...PR,
      headSha: 'a'.repeat(40),
      updatedAt: '2024-01-01T00:00:00Z',
    });
  });
}

async function addPrediction(tx: TenantTx, instId: string, id: string, createdAt: Date) {
  const inputHash = `sha256:${createHash('sha256').update(id).digest('hex')}`;
  await savePrediction(tx, {
    installationId: instId,
    report: { ...base, id, inputHash, createdAt: createdAt.toISOString() },
    graph: { ...graph0, predictionId: id },
    timings: {},
  });
  await tx.query('UPDATE predictions SET created_at = $2 WHERE id = $1', [id, createdAt]);
  // savePrediction records the analysis too.
  await tx.query('UPDATE analyses SET created_at = $2 WHERE prediction_id = $1', [id, createdAt]);
}

describe('data lifecycle against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 4 });
    await migrate(client);
  }, 120_000);
  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  const schemaExists = async (instId: string) =>
    (
      await client.pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [
        tenantSchemaName(instId),
      ])
    ).rowCount === 1;

  it('purges an uninstalled tenant once due: schema dropped, public rows deleted, tombstone kept', async () => {
    const inst = { id: 'inst_000000000D', githubInstallationId: 501, accountLogin: 'acme' };
    const other = { id: 'inst_000000000E', githubInstallationId: 502, accountLogin: 'other' };
    for (const i of [inst, other]) {
      await registerInstallation(client, i);
      await seedTenant(client, i.id);
      await withTenant(client, i.id, (tx) =>
        addPrediction(tx, i.id, i === inst ? 'pred_01JDA1P9QD' : 'pred_01JDA1P9QE', ago(1)),
      );
    }
    await writeAudit(client, { actor: 'usr_1', action: 'settings.update', target: REPO.id });
    await writeAudit(client, {
      actor: 'github:x',
      action: 'check.acknowledge',
      target: `${REPO.id}/check/9`,
    });
    await writeAudit(client, { actor: 'usr_1', action: 'other', target: 'repo_ZZZZZZZZZZ' });

    // Installed: nothing is due, and a purge is refused.
    expect(await dueDeletions(client, NOW)).toEqual([]);
    expect(await purgeInstallation(client, inst.id, NOW)).toBeNull();

    await scheduleDeletion(client, inst.githubInstallationId);
    const later = new Date(Date.now() + 31 * DAY);
    expect(await dueDeletions(client, new Date(Date.now() + 29 * DAY))).toEqual([]);
    expect(await dueDeletions(client, later)).toEqual([{ id: inst.id, githubInstallationId: 501 }]);
    expect(await purgeInstallation(client, inst.id, new Date(Date.now() + 29 * DAY))).toBeNull();

    const tomb = await purgeInstallation(client, inst.id, later);
    expect(tomb).toMatchObject({ installationId: inst.id, githubInstallationId: 501 });
    expect(tomb!.counts).toMatchObject({
      repos: 1,
      pull_requests: 1,
      predictions: 1,
      prediction_graphs: 1,
      analyses: 1,
      'public.object_index': 1,
      // Both of its repository's audit entries; another target's entry stays.
      'public.audit_log': 2,
    });
    expect(await schemaExists(inst.id)).toBe(false);
    const row = await client.pool.query<{
      account_login: string;
      account_type: string | null;
      purged_at: Date;
      purge_counts: Record<string, number>;
    }>(
      'SELECT account_login, account_type, purged_at, purge_counts FROM installations WHERE id = $1',
      [inst.id],
    );
    expect(row.rows[0]).toMatchObject({ account_login: PURGED_LOGIN, account_type: null });
    expect(row.rows[0]!.purge_counts).toEqual(tomb!.counts);
    expect(
      (await client.pool.query('SELECT target FROM audit_log ORDER BY id')).rows.map(
        (r: { target: string }) => r.target,
      ),
    ).toEqual(['repo_ZZZZZZZZZZ']);
    // The other tenant is untouched.
    expect(await schemaExists(other.id)).toBe(true);
    expect(
      (await client.pool.query('SELECT id FROM object_index ORDER BY id')).rows.map(
        (r: { id: string }) => r.id,
      ),
    ).toEqual(['pred_01JDA1P9QE']);
    // Done once: no longer due, a second purge does nothing.
    expect(await dueDeletions(client, later)).toEqual([]);
    expect(await purgeInstallation(client, inst.id, later)).toBeNull();

    // Reinstalled after the purge: a fresh, empty tenant and no tombstone.
    await registerInstallation(client, { ...inst, accountLogin: 'acme' });
    expect(await schemaExists(inst.id)).toBe(true);
    expect(await findInstallation(client, inst.id)).toMatchObject({
      deletedAt: null,
      purgedAt: null,
    });
    const repos = await withTenant(client, inst.id, (tx) => tx.query('SELECT 1 FROM repos'));
    expect(repos.rowCount).toBe(0);
    // The append-only purge record survives the reinstall (backup restores re-apply deletions from it).
    expect(tomb!.repoIds.length).toBe(1);
    const purges = await client.pool.query<{ installation_id: string; repo_ids: string[] }>(
      'SELECT installation_id, repo_ids FROM installation_purges WHERE installation_id = $1',
      [inst.id],
    );
    expect(purges.rows).toEqual([{ installation_id: inst.id, repo_ids: tomb!.repoIds }]);
    // Reinstalled with the same repository: its mirror is live again, not retired.
    expect(tomb!.repoIds).toEqual([REPO.id]);
    await withTenant(client, inst.id, (tx) => addRepos(tx, [REPO]));
    expect(await retiredRepoIds(client)).not.toContain(REPO.id);
    // Kept while any live tenant still holds it (the other tenant does), retired once none does: here the other
    // tenant is uninstalled (not yet purged), which retires its repositories too.
    await withTenant(client, inst.id, (tx) => tx.query('DELETE FROM repos'));
    expect(await retiredRepoIds(client)).not.toContain(REPO.id);
    await scheduleDeletion(client, other.githubInstallationId);
    expect(await retiredRepoIds(client)).toContain(REPO.id);
  });

  it('a reinstall that arrives before the purge wins; a request makes deletion due now', async () => {
    const inst = { id: 'inst_000000000F', githubInstallationId: 503, accountLogin: 'race' };
    await registerInstallation(client, inst);
    await seedTenant(client, inst.id);
    await scheduleDeletion(client, inst.githubInstallationId);
    await registerInstallation(client, inst); // reinstalled within the 30 days
    expect(await purgeInstallation(client, inst.id, new Date(Date.now() + 40 * DAY))).toBeNull();
    expect(await schemaExists(inst.id)).toBe(true);

    // The purge holds the row lock: a concurrent reinstall waits, then revives the row with a fresh schema.
    await scheduleDeletion(client, inst.githubInstallationId);
    const purge = purgeInstallation(client, inst.id, new Date(Date.now() + 40 * DAY));
    const reinstall = registerInstallation(client, inst);
    const [tomb] = await Promise.all([purge, reinstall]);
    expect(tomb).not.toBeNull();
    expect(await schemaExists(inst.id)).toBe(true);
    expect(await findInstallation(client, String(inst.githubInstallationId))).toMatchObject({
      id: inst.id,
      deletedAt: null,
      purgedAt: null,
    });

    // An operator request: due now, even before the 30 days.
    expect(await requestDeletion(client, inst.id, NOW)).toBe(true);
    expect((await dueDeletions(client, NOW)).map((d) => d.id)).toContain(inst.id);
    expect(await purgeInstallation(client, inst.id, NOW)).not.toBeNull();
    expect(await requestDeletion(client, inst.id, NOW)).toBe(false); // already purged
    expect(await findInstallation(client, 'inst_0000000ZZZ')).toBeNull();
  });

  it('retention keeps 12 months of graphs and CI, 24 months of predictions, to the day', async () => {
    const inst = { id: 'inst_000000000G', githubInstallationId: 504, accountLogin: 'keep' };
    await registerInstallation(client, inst);
    await seedTenant(client, inst.id);
    const d12 = 365; // 2025-12-10 is 12 months before NOW
    const d24 = 730; // 2024-12-10 is 24 months before NOW
    await withTenant(client, inst.id, async (tx) => {
      // Predictions just inside / outside 24 months, and one inside 24 but outside 12 months.
      await addPrediction(tx, inst.id, 'pred_01JDA1P9Q1', ago(d24 - 1));
      await addPrediction(tx, inst.id, 'pred_01JDA1P9Q2', ago(d24 + 1));
      await addPrediction(tx, inst.id, 'pred_01JDA1P9Q3', ago(d12 + 1));
      await addPrediction(tx, inst.id, 'pred_01JDA1P9Q4', ago(d12 - 1));
      // One analysis row per PR head: point it at the oldest prediction so the 24-month rule takes it.
      await tx.query("UPDATE analyses SET prediction_id = 'pred_01JDA1P9Q2', created_at = $1", [
        ago(d24 + 1),
      ]);
      for (const [id, pred] of [
        ['dis_01JDA1P9Q1', 'pred_01JDA1P9Q1'],
        ['dis_01JDA1P9Q2', 'pred_01JDA1P9Q2'],
      ] as const) {
        await createDismissal(tx, {
          id,
          predictionId: pred,
          itemId: 'itm_0000000001',
          userId: 'usr_0000000001',
          reason: 'not_relevant',
          note: null,
          createdAt: ago(d24 - 1),
        });
        await indexObject(tx, { id, installationId: inst.id, repoId: REPO.id });
      }
      await tx.query(
        `INSERT INTO outcome_windows (prediction_id, pr_id, merge_sha, merged_at, closes_at, head_matches)
         VALUES ('pred_01JDA1P9Q2', $1, $2, $3, $4, true)`,
        [PR.id, 'c'.repeat(40), ago(d24 + 1), ago(d24 - 13)],
      );
      // Snapshots: an old base with a recent delta (kept), an old leaf (deleted), a recent one (kept).
      const snap = (c: string) => ({ commitSha: c.repeat(40), symbols: [], edges: [] });
      await saveSnapshot(tx, { repoId: REPO.id, snapshot: snap('1') });
      await saveSnapshot(tx, {
        repoId: REPO.id,
        snapshot: snap('2'),
        baseCommitSha: '1'.repeat(40),
      });
      await saveSnapshot(tx, { repoId: REPO.id, snapshot: snap('3') });
      await saveSnapshot(tx, { repoId: REPO.id, snapshot: snap('4') });
      // '1' (base of '2') and '3' are older than 12 months; '2' and '4' are not.
      await tx.query(
        `UPDATE graph_snapshots
         SET created_at = CASE WHEN commit_sha = ANY($1::text[]) THEN $2::timestamptz ELSE $3::timestamptz END`,
        [['1'.repeat(40), '3'.repeat(40)], ago(d12 + 1), ago(d12 - 1)],
      );
      for (const [id, days] of [
        [701, d12 + 1],
        [702, d12 - 1],
      ] as const) {
        const at = ago(days).toISOString();
        await saveCiRun(
          tx,
          {
            id,
            repoId: REPO.id,
            headSha: 'd'.repeat(40),
            workflowName: 'CI',
            headBranch: 'main',
            event: 'push',
            attempt: 1,
            conclusion: 'success',
            onDefaultBranch: true,
            prNumbers: [],
            startedAt: at,
            completedAt: at,
            durationMs: 1,
            testsStatus: 'parsed',
          },
          [],
          [{ file: 'a.test.ts', suite: 's', name: 'n', status: 'passed', durationMs: 1 }],
        );
      }
    });

    await withTenant(client, inst.id, async (tx) => {
      for (const [id, days] of [
        ['cov_0000000001', d12 + 1],
        ['cov_0000000002', d12 - 1],
      ] as const)
        await saveCoverageUpload(
          tx,
          {
            id,
            repoId: REPO.id,
            commitSha: 'e'.repeat(40),
            runner: 'vitest',
            runId: 1,
            entries: [{ testFile: 'a.test.ts', file: 'a.ts', ranges: [[1, 2]] }],
          },
          ago(days),
        );
    });

    const counts = await applyRetention(client, inst.id, NOW);
    expect(counts).toEqual({
      coverage_uploads: 1,
      'public.object_index': 2, // pred_…Q2 and dis_…Q2
      dismissals: 1,
      outcome_windows: 1,
      prediction_graphs: 3, // Q2 (24 months), Q1 and Q3 (12 months); Q4's stays
      analyses: 1,
      predictions: 1,
      graph_snapshots: 1,
      ci_runs: 1,
    });
    const left = await withTenant(client, inst.id, async (tx) => ({
      predictions: (
        await tx.query<{ id: string }>('SELECT id FROM predictions ORDER BY id')
      ).rows.map((r) => r.id),
      graphs: (
        await tx.query<{ id: string }>(
          'SELECT prediction_id AS id FROM prediction_graphs ORDER BY 1',
        )
      ).rows.map((r) => r.id),
      snapshots: (
        await tx.query<{ c: string }>(
          'SELECT left(commit_sha, 1) AS c FROM graph_snapshots ORDER BY 1',
        )
      ).rows.map((r) => r.c),
      runs: (await tx.query<{ id: string }>('SELECT id FROM ci_runs ORDER BY id')).rows.map((r) =>
        Number(r.id),
      ),
      tests: Number(
        (await tx.query<{ n: string }>('SELECT count(*) AS n FROM ci_tests')).rows[0]!.n,
      ),
      coverage: (
        await tx.query<{ upload_id: string }>('SELECT upload_id FROM coverage_entries')
      ).rows.map((r) => r.upload_id),
    }));
    expect(left).toEqual({
      predictions: ['pred_01JDA1P9Q1', 'pred_01JDA1P9Q3', 'pred_01JDA1P9Q4'],
      graphs: ['pred_01JDA1P9Q4'],
      snapshots: ['1', '2', '4'],
      runs: [702],
      tests: 1,
      coverage: ['cov_0000000002'],
    });
    // Idempotent.
    expect(await applyRetention(client, inst.id, NOW)).toEqual({});
  });

  it('records lifecycle runs; the last successful one is what the staleness alert reads', async () => {
    expect(await lastLifecycleSuccess(client, 'retention')).toBeNull();
    const t = (s: string) => new Date(`2026-12-0${s}T00:00:00Z`);
    await recordLifecycleRun(client, {
      kind: 'retention',
      startedAt: t('1'),
      finishedAt: t('1'),
      ok: true,
      counts: {},
    });
    await recordLifecycleRun(client, {
      kind: 'retention',
      startedAt: t('2'),
      finishedAt: t('2'),
      ok: false,
      counts: {},
    });
    expect(await lastLifecycleSuccess(client, 'retention')).toEqual(t('1'));
    expect(await lastLifecycleSuccess(client, 'deletion')).toBeNull();
  });

  it('migrateAllTenants brings existing tenants up to date and skips purged ones', async () => {
    const inst = { id: 'inst_000000000M', githubInstallationId: 601, accountLogin: 'm' };
    await registerInstallation(client, inst);
    // As if the tenant was created before 0006: drop its column and forget the migration.
    await withTenant(client, inst.id, async (tx) => {
      await tx.query('ALTER TABLE repo_usage DROP COLUMN llm_tokens');
      await tx.query("DELETE FROM tenant_migrations WHERE name = '0006_llm_usage.sql'");
    });
    const applied = await migrateAllTenants(client);
    expect(applied).toEqual({ [inst.id]: ['0006_llm_usage.sql'] });
    const col = await client.pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'repo_usage'
         AND column_name = 'llm_tokens'`,
      [tenantSchemaName(inst.id)],
    );
    expect(col.rowCount).toBe(1);
    // Idempotent, and purged installations (no schema) are skipped.
    expect(await migrateAllTenants(client)).toEqual({});
  });
});
