// @ahal/vitest-config — shared Vitest presets.
//
// - unit: node environment, excludes *.int.test.ts. `coverage: true` enforces the 90% line
//   threshold; only backend/core/* packages opt in (plan Section 10).
// - integration: only *.int.test.ts, long timeouts, files run one at a time.
import { defineConfig } from 'vitest/config';

const conditions = ['@ahal/source', 'import', 'module', 'node', 'default'];

const resolve = { conditions };
const ssr = { resolve: { conditions, externalConditions: conditions } };

/** @param {{ coverage?: boolean }} [options] */
export function unitConfig(options = {}) {
  return defineConfig({
    resolve,
    ssr,
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      exclude: ['**/*.int.test.ts', '**/node_modules/**', '**/dist/**'],
      passWithNoTests: false,
      coverage: {
        enabled: options.coverage === true,
        provider: 'v8',
        include: ['src/**/*.ts'],
        exclude: ['src/**/*.test.ts'],
        reporter: ['text-summary', 'lcov'],
        thresholds: options.coverage === true ? { lines: 90 } : undefined,
      },
    },
  });
}

export function integrationConfig() {
  return defineConfig({
    resolve,
    ssr,
    test: {
      environment: 'node',
      include: ['src/**/*.int.test.ts', 'test/**/*.int.test.ts'],
      testTimeout: 120_000,
      hookTimeout: 180_000,
      fileParallelism: false,
    },
  });
}
