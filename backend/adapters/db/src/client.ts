// Drizzle (node-postgres) client, public migrations and tenant schema names.
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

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

export interface DbOptions {
  /** Pool size (default 10). */
  max?: number;
  /** Postgres cancels a statement that runs longer (default: no limit; migrations and the CLI need none). */
  statementTimeoutMs?: number;
  /** Postgres ends a session whose open transaction sits idle longer, releasing its locks (default: no limit). */
  idleInTransactionTimeoutMs?: number;
  /** Told when Postgres closes a connection (a limit, a restart); the pool replaces it. */
  onConnectionError?: (error: Error) => void;
}

export function createDb(databaseUrl: string, options: DbOptions = {}): DbClient {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: options.max ?? 10,
    connectionTimeoutMillis: 2_000,
    ...(options.statementTimeoutMs ? { statement_timeout: options.statementTimeoutMs } : {}),
    ...(options.idleInTransactionTimeoutMs
      ? { idle_in_transaction_session_timeout: options.idleInTransactionTimeoutMs }
      : {}),
  });
  // A connection Postgres closes (the idle-in-transaction limit, a restart) emits `error` on the pool when idle and on
  // the client when checked out; without a listener either ends the process. The pool replaces the connection, and the
  // query that was using it still rejects.
  const onError = options.onConnectionError ?? (() => undefined);
  // An idle client's error reaches the pool too: report each error once, from the client.
  pool.on('error', () => undefined);
  pool.on('connect', (client) => client.on('error', onError));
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
