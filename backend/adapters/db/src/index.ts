// @ahal/db — Drizzle (node-postgres) client, migrations and the tenant-schema helper.
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

import { NotImplementedError } from '@ahal/errors';

import * as schema from './schema/index.js';

export { schema };
export type Db = NodePgDatabase<typeof schema>;

/** Folder with drizzle-kit SQL migrations (same relative location from src/ and dist/). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

export interface DbClient {
  db: Db;
  pool: pg.Pool;
  /** `SELECT 1` — used by /readyz. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createDb(databaseUrl: string, options: { max?: number } = {}): DbClient {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: options.max ?? 10,
    connectionTimeoutMillis: 2_000,
  });
  const db = drizzle(pool, { schema });
  return {
    db,
    pool,
    ping: async () => {
      await db.execute(sql`select 1`);
    },
    close: () => pool.end(),
  };
}

/** Applies every pending migration in MIGRATIONS_FOLDER. */
export async function migrate(client: DbClient): Promise<void> {
  await drizzleMigrate(client.db, { migrationsFolder: MIGRATIONS_FOLDER });
}

/** Per-tenant schema name for an installation, e.g. `tenant_inst_01jd8y3a1b2c`. */
export const tenantSchemaName = (installationId: string): string => {
  if (!/^inst_[0-9A-HJKMNP-TV-Z]{10,26}$/.test(installationId))
    throw new Error('invalid installation id');
  return `tenant_${installationId.toLowerCase()}`;
};

/** Creates the per-tenant schema and its tables. Planned for B2 (tables) / B6 (installation flow). */
export function createTenantSchema(_client: DbClient, _installationId: string): Promise<void> {
  return Promise.reject(new NotImplementedError('B2/B6', 'createTenantSchema'));
}
