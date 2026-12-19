// Coverage for the API (kickoff §7: ≥ 85 % lines): unit and integration tests in one run, so the handlers that only
// the Testcontainers suites reach are counted. Excluded: the process entry point (server.ts: env, Redis, signals) and
// the barrel file. Run with `pnpm --filter @ahal/api test:coverage` (needs Docker).
import { coverageRunConfig } from '@ahal/vitest-config';

export default coverageRunConfig({ lines: 85, coverageExclude: ['src/server.ts', 'src/index.ts'] });
