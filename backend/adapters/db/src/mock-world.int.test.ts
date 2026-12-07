// The mock-world seed (B7, `pnpm db:seed:mock-world`): re-running it replaces the earlier seed instead of
// duplicating or failing, and it leaves other installations alone.
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb, migrate, registerInstallation, withTenant, type DbClient } from './index.js';
import { MOCK_WORLD, seedMockWorld } from './mock-world.js';

describe('seedMockWorld against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
    await migrate(client);
  }, 120_000);
  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  const counts = async () => {
    const tenant = await withTenant(client, MOCK_WORLD.installation.id, async (tx) => {
      const n = async (table: string) =>
        Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]!.n);
      return {
        repos: await n('repos'),
        pullRequests: await n('pull_requests'),
        predictions: await n('predictions'),
        analyses: await n('analyses'),
        backtests: await n('backtest_runs'),
      };
    });
    const index = await client.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM object_index WHERE installation_id = $1',
      [MOCK_WORLD.installation.id],
    );
    return { ...tenant, indexed: Number(index.rows[0]!.n) };
  };

  it('is idempotent and touches only its own installation', async () => {
    const other = {
      id: 'inst_0000000009',
      githubInstallationId: 9,
      accountLogin: 'someone-else',
      accountType: 'user' as const,
    };
    await registerInstallation(client, other);
    await seedMockWorld(client);
    const first = await counts();
    expect(first.repos).toBe(MOCK_WORLD.repos.length);
    expect(first.predictions).toBeGreaterThan(0);
    expect(first.indexed).toBe(first.predictions);
    expect(first.backtests).toBe(1);

    await seedMockWorld(client);
    expect(await counts()).toEqual(first);
    const kept = await client.pool.query('SELECT 1 FROM installations WHERE id = $1', [other.id]);
    expect(kept.rowCount).toBe(1);
  }, 60_000);
});
