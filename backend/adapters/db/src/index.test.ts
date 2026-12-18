import { describe, expect, it } from 'vitest';

import {
  createTenantSchema,
  MIGRATIONS_FOLDER,
  schema,
  TENANT_MIGRATIONS_FOLDER,
  tenantSchemaName,
  withTenant,
  type DbClient,
} from './index.js';

describe('@ahal/db', () => {
  it('defines the public tables', () => {
    expect(Object.keys(schema).sort()).toEqual([
      'auditLog',
      'calibrationRuns',
      'installationPurges',
      'installations',
      'lifecycleRuns',
      'objectIndex',
      'sessions',
      'users',
    ]);
  });

  it('points at the migrations folder', () => {
    expect(MIGRATIONS_FOLDER).toMatch(/adapters\/db\/migrations$/);
  });

  it('derives tenant schema names and rejects anything that is not an installation ID', async () => {
    expect(tenantSchemaName('inst_01JD8Y3A1B2C')).toBe('tenant_inst_01jd8y3a1b2c');
    expect(() => tenantSchemaName('x; drop table users')).toThrow();
    await expect(createTenantSchema({} as DbClient, 'x"; drop schema public')).rejects.toThrow(
      /invalid installation id/,
    );
    await expect(withTenant({} as DbClient, "inst_';--", () => Promise.resolve(1))).rejects.toThrow(
      /invalid installation id/,
    );
  });

  it('keeps per-tenant SQL in a folder next to the public migrations', () => {
    expect(TENANT_MIGRATIONS_FOLDER).toMatch(/adapters\/db\/tenant-migrations$/);
  });
});
