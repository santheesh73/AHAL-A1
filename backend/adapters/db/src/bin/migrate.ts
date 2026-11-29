// `pnpm db:migrate` — applies migrations to DATABASE_URL.
import { loadDbConfig } from '@ahal/config';

import { createDb, migrate } from '../index.js';

const { DATABASE_URL } = loadDbConfig();
const client = createDb(DATABASE_URL, { max: 1 });
try {
  await migrate(client);
  process.stdout.write('migrations applied\n');
} finally {
  await client.close();
}
