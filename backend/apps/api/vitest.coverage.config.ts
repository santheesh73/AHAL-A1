// Coverage for the API (kickoff §7: ≥ 85 % lines): unit and integration tests in one run, so the handlers that only
// the Testcontainers suites reach are counted. Excluded: the process entry point (server.ts: env, Redis, signals) and
// the barrel file. Run with `pnpm --filter @ahal/api test:coverage` (needs Docker).
import { defineConfig, mergeConfig } from 'vitest/config';

import { integrationConfig, unitConfig } from '@ahal/vitest-config';

const unit = unitConfig();
const int = integrationConfig();
// mergeConfig concatenates arrays, so the unit preset's include/exclude (which drop *.int.test.ts) are replaced here.
unit.test = {
  ...unit.test,
  include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
  exclude: ['**/node_modules/**', '**/dist/**'],
};

export default mergeConfig(
  unit,
  defineConfig({
    test: {
      testTimeout: int.test?.testTimeout,
      hookTimeout: int.test?.hookTimeout,
      fileParallelism: false,
      coverage: {
        enabled: true,
        provider: 'v8',
        include: ['src/**/*.ts'],
        exclude: ['**/*.test.ts', 'src/server.ts', 'src/index.ts'],
        reporter: ['text', 'text-summary'],
        thresholds: { lines: 85 },
      },
    },
  }),
);
