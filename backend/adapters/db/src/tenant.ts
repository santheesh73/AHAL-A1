// Tenant isolation (ADR 0010): one Postgres schema per installation, selected per transaction with
// `SET LOCAL search_path`. Nothing outside `withTenant` ever sees tenant tables, and the schema name is derived
// from a validated installation ID, never from free text.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import type pg from 'pg';

import { tenantSchemaName, type DbClient } from './client.js';

/** Folder with the per-tenant SQL migrations (same relative location from src/ and dist/). */
export const TENANT_MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../tenant-migrations', import.meta.url),
);

/** A connection inside a tenant transaction: unqualified table names resolve to the tenant's schema. */
export type TenantTx = pg.PoolClient;

const quoteSchema = (installationId: string): string => `"${tenantSchemaName(installationId)}"`;

async function inTransaction<T>(
  client: DbClient,
  fn: (tx: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const tx = await client.pool.connect();
  try {
    await tx.query('BEGIN');
    const result = await fn(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
}

/**
 * Points the transaction at the tenant's schema. A missing schema is an error: `SET search_path` accepts one that does
 * not exist and every statement would then fall through to `public`.
 */
async function useTenantSchema(tx: pg.PoolClient, installationId: string): Promise<void> {
  const name = tenantSchemaName(installationId);
  const { rowCount } = await tx.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [name]);
  if (!rowCount)
    throw new Error(`tenant schema ${name} does not exist (call createTenantSchema first)`);
  await tx.query(`SET LOCAL search_path TO ${quoteSchema(installationId)}, public`);
}

/** Runs `fn` in one transaction whose `search_path` is the installation's schema, then `public`. */
export async function withTenant<T>(
  client: DbClient,
  installationId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  quoteSchema(installationId); // rejects an invalid ID before a connection is taken
  return await inTransaction(client, async (tx) => {
    await useTenantSchema(tx, installationId);
    return fn(tx);
  });
}

/** Applies pending tenant migrations to an existing tenant schema; returns the names applied now. */
export async function migrateTenant(client: DbClient, installationId: string): Promise<string[]> {
  const schema = quoteSchema(installationId);
  const files = (await readdir(TENANT_MIGRATIONS_FOLDER)).filter((f) => f.endsWith('.sql')).sort();
  return inTransaction(client, async (tx) => {
    // One migrator per schema at a time.
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`tenant-migrate:${schema}`]);
    await useTenantSchema(tx, installationId);
    await tx.query(
      'CREATE TABLE IF NOT EXISTS tenant_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Set(
      (await tx.query<{ name: string }>('SELECT name FROM tenant_migrations')).rows.map(
        (r) => r.name,
      ),
    );
    const applied: string[] = [];
    for (const name of files) {
      if (done.has(name)) continue;
      await tx.query(await readFile(`${TENANT_MIGRATIONS_FOLDER}/${name}`, 'utf8'));
      await tx.query('INSERT INTO tenant_migrations (name) VALUES ($1)', [name]);
      applied.push(name);
    }
    return applied;
  });
}

/**
 * Brings every existing tenant schema up to date (the release command runs it after the public migrations, B9):
 * without it, a tenant created before a new tenant migration would never get it. Purged installations have no
 * schema and are skipped. Returns the migrations applied per tenant (only tenants that changed).
 */
export async function migrateAllTenants(client: DbClient): Promise<Record<string, string[]>> {
  const { rows } = await client.pool.query<{ id: string }>(
    `SELECT i.id FROM installations i
     WHERE i.purged_at IS NULL AND EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = 'tenant_' || lower(i.id))
     ORDER BY i.id`,
  );
  const applied: Record<string, string[]> = {};
  for (const { id } of rows) {
    const names = await migrateTenant(client, id);
    if (names.length) applied[id] = names;
  }
  return applied;
}

/** Creates the tenant's schema (idempotent) and brings it up to date. */
export async function createTenantSchema(client: DbClient, installationId: string): Promise<void> {
  const schema = quoteSchema(installationId);
  await client.pool.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await migrateTenant(client, installationId);
}

/** The tenant (`inst_…`) of a live GitHub App installation, or null when unknown or deleted. */
export async function installationIdFor(
  client: DbClient,
  githubInstallationId: number,
): Promise<string | null> {
  const { rows } = await client.pool.query<{ id: string }>(
    'SELECT id FROM installations WHERE github_installation_id = $1 AND deleted_at IS NULL',
    [githubInstallationId],
  );
  return rows[0]?.id ?? null;
}

/**
 * True when the installation is known and uninstalled (or deleted by an operator, possibly already purged): its jobs
 * are skipped, not retried. False for a live one and for one not registered yet (whose jobs retry).
 */
export async function installationDeleted(
  client: DbClient,
  githubInstallationId: number,
): Promise<boolean> {
  const { rows } = await client.pool.query<{ deleted: boolean }>(
    'SELECT deleted_at IS NOT NULL AS deleted FROM installations WHERE github_installation_id = $1',
    [githubInstallationId],
  );
  return rows[0]?.deleted === true;
}

/** Live installations (not deleted), for per-tenant sweeps (B8 outcome sweep). Ordered by tenant ID. */
export async function liveInstallations(
  client: DbClient,
): Promise<{ id: string; githubInstallationId: number }[]> {
  const { rows } = await client.pool.query<{ id: string; github_installation_id: string }>(
    'SELECT id, github_installation_id FROM installations WHERE deleted_at IS NULL ORDER BY id',
  );
  return rows.map((r) => ({ id: r.id, githubInstallationId: Number(r.github_installation_id) }));
}
