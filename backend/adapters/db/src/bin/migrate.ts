// `pnpm db:migrate` (and the deploy's release command) — applies the public migrations to DATABASE_URL, then brings
// every existing tenant schema up to date (new tenants are migrated when they are created).
import { loadDbConfig } from '@ahal/config';

import { createDb, migrate, migrateAllTenants } from '../index.js';

const { DATABASE_URL } = loadDbConfig();
const client = createDb(DATABASE_URL, { max: 1 });
try {
  await migrate(client);
  const tenants = await migrateAllTenants(client);
  for (const [tenant, names] of Object.entries(tenants))
    process.stdout.write(`${tenant}: ${names.join(', ')}\n`);
  process.stdout.write(`migrations applied (${Object.keys(tenants).length} tenant(s) updated)\n`);
} finally {
  await client.close();
}
