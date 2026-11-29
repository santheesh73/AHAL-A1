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
});
