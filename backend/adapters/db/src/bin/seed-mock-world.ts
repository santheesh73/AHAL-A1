// `pnpm db:seed:mock-world` — loads the contract's mock world into DATABASE_URL for local development (B7): the live
// API then serves what the mocks show. Replaces an earlier seed of it; refused when NODE_ENV=production.
import { loadDbConfig } from '@ahal/config';

import { createDb, migrate } from '../index.js';
import { MOCK_WORLD, seedMockWorld } from '../mock-world.js';

if (process.env.NODE_ENV === 'production') {
  process.stderr.write('db:seed:mock-world is refused when NODE_ENV=production\n');
  process.exit(1);
}
const { DATABASE_URL } = loadDbConfig();
const client = createDb(DATABASE_URL, { max: 2 });
try {
  await migrate(client);
  await seedMockWorld(client);
  process.stdout.write(
    `mock world seeded: installation ${MOCK_WORLD.installation.id} (${MOCK_WORLD.installation.accountLogin}), ` +
      `${MOCK_WORLD.repos.length} repositories, user ${MOCK_WORLD.user.login}\n`,
  );
} finally {
  await client.close();
}
