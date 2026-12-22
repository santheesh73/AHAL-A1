import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb, migrate, type DbClient } from './index.js';

describe('@ahal/db against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('migrates, then pings', async () => {
    await migrate(client);
    await expect(client.ping()).resolves.toBeUndefined();
    const { rows } = await client.db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining(['audit_log', 'installations', 'users']),
    );
  });

  it('is idempotent', async () => {
    await expect(migrate(client)).resolves.toBeUndefined();
  });

  it('cancels a statement over the limit, and only with a limit (ADR 0022)', async () => {
    const limited = createDb(container.getConnectionUri(), { max: 1, statementTimeoutMs: 100 });
    try {
      await expect(limited.pool.query('SELECT pg_sleep(5)')).rejects.toThrow(/statement timeout/);
      await expect(limited.ping()).resolves.toBeUndefined();
      await expect(client.pool.query('SELECT pg_sleep(0.3)')).resolves.toBeDefined();
    } finally {
      await limited.close();
    }
  });

  it('ends an abandoned transaction without ending the process, and the pool recovers', async () => {
    const seen: string[] = [];
    const limited = createDb(container.getConnectionUri(), {
      max: 1,
      idleInTransactionTimeoutMs: 100,
      onConnectionError: (e) => seen.push(e.message),
    });
    try {
      const c = await limited.pool.connect();
      await c.query('BEGIN');
      await new Promise((r) => setTimeout(r, 500));
      await expect(c.query('SELECT 1')).rejects.toThrow();
      expect(seen.join()).toMatch(/idle-in-transaction/);
      c.release(true);
      await expect(limited.ping()).resolves.toBeUndefined();
    } finally {
      await limited.close();
    }
  });
});
