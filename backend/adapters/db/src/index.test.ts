import { describe, expect, it } from 'vitest';

import {
  createTenantSchema,
  MIGRATIONS_FOLDER,
  schema,
  tenantSchemaName,
  type DbClient,
} from './index.js';

describe('@ahal/db', () => {
  it('defines the public tables', () => {
    expect(Object.keys(schema).sort()).toEqual(['auditLog', 'installations', 'users']);
  });

  it('points at the migrations folder', () => {
    expect(MIGRATIONS_FOLDER).toMatch(/adapters\/db\/migrations$/);
  });

  it('derives tenant schema names and stubs tenant creation', async () => {
    expect(tenantSchemaName('inst_01JD8Y3A1B2C')).toBe('tenant_inst_01jd8y3a1b2c');
    expect(() => tenantSchemaName('x; drop table users')).toThrow();
    await expect(createTenantSchema({} as DbClient, 'inst_01JD8Y3A1B2C')).rejects.toThrow(/B2\/B6/);
  });
});
