import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Backtest } from '@ahal/contracts';

import {
  createDb,
  createTenantSchema,
  latestBacktestRun,
  migrate,
  saveBacktestRun,
  upsertRepo,
  withTenant,
  type DbClient,
} from './index.js';

const TENANT = 'inst_01JD8Y3A1B2E';
const OTHER = 'inst_01JD8Y3A1B2F';
const REPO = { id: 'repo_bt', fullName: 'acme/shop', defaultBranch: 'main' };
const METHODS = ['ahal', 'changed_files', 'directory', 'cochange', 'static'] as const;

function backtest(runId: string, completedAt: string | null, recall = 0.5): Backtest {
  return {
    runId,
    status: completedAt === null ? 'running' : 'completed',
    preregistrationHash: `sha256:${'a'.repeat(64)}`,
    labelTiers: ['T2', 'T3'],
    prCount: 100,
    completedAt,
    reportUrl: null,
    methods: METHODS.map((method) => ({
      method,
      recallAt10: recall,
      recallAt25: recall,
      precisionAt10: 0.1,
      precisionAt25: 0.05,
    })),
    recallCurve: METHODS.map((method) => ({
      method,
      points: [
        { k: 10, recall },
        { k: 25, recall },
      ],
    })),
    testSelection: null,
  };
}

describe('backtest runs against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
    await migrate(client);
    await createTenantSchema(client, TENANT);
    await createTenantSchema(client, OTHER);
    await withTenant(client, TENANT, (tx) => upsertRepo(tx, REPO));
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('round-trips the E14 object and returns the latest completed official run', async () => {
    await withTenant(client, TENANT, async (tx) => {
      expect(await latestBacktestRun(tx, REPO.id)).toBeNull();
      const older = backtest('bt_00000000000000000000000001', '2026-12-01T10:00:00.000Z', 0.4);
      const newer = backtest('bt_00000000000000000000000002', '2026-12-02T10:00:00.000Z', 0.6);
      const exploratory = backtest(
        'bt_00000000000000000000000003',
        '2026-12-03T10:00:00.000Z',
        0.9,
      );
      const running = backtest('bt_00000000000000000000000004', null);
      for (const [b, official] of [
        [older, true],
        [newer, true],
        [exploratory, false],
        [running, true],
      ] as const)
        await saveBacktestRun(tx, {
          repoId: REPO.id,
          backtest: b,
          official,
          baselines: { margin: 0.1 },
        });

      expect(await latestBacktestRun(tx, REPO.id)).toEqual({ backtest: newer, official: true });
      expect(await latestBacktestRun(tx, REPO.id, { includeExploratory: true })).toEqual({
        backtest: exploratory,
        official: false,
      });
    });
  });

  it('upserts by run ID (a re-run replaces the row)', async () => {
    await withTenant(client, TENANT, async (tx) => {
      const id = 'bt_00000000000000000000000005';
      await saveBacktestRun(tx, {
        repoId: REPO.id,
        backtest: backtest(id, null),
        official: true,
        baselines: {},
      });
      const done = backtest(id, '2026-12-04T10:00:00.000Z', 0.7);
      await saveBacktestRun(tx, { repoId: REPO.id, backtest: done, official: true, baselines: {} });
      const { rows } = await tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM backtest_runs WHERE id = $1',
        [id],
      );
      expect(rows[0]!.n).toBe(1);
      expect((await latestBacktestRun(tx, REPO.id))?.backtest).toEqual(done);
    });
  });

  it('rejects an invalid object before writing and keeps tenants apart', async () => {
    await withTenant(client, TENANT, async (tx) => {
      const bad = {
        ...backtest('bt_00000000000000000000000006', null),
        completedAt: '2026-12-04T10:00:00.000Z',
      };
      await expect(
        saveBacktestRun(tx, { repoId: REPO.id, backtest: bad, official: true, baselines: {} }),
      ).rejects.toThrow(/completedAt/);
    });
    await withTenant(client, OTHER, async (tx) => {
      expect(await latestBacktestRun(tx, REPO.id, { includeExploratory: true })).toBeNull();
    });
  });
});
