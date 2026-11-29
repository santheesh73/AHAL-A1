// @ahal/vitest-config — shared Vitest presets.
//
// - unit: node environment, excludes *.int.test.ts. `coverage: true` enforces the 90% line
//   threshold; only backend/core/* packages opt in (plan Section 10).
// - integration: only *.int.test.ts, long timeouts, files run one at a time.
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';

import { defineConfig } from 'vitest/config';

const conditions = ['@ahal/source', 'module', 'node', 'development|production'];

const resolve = { conditions };
const ssr = { resolve: { conditions } };

/**
 * Reads files at config time and hands them to tests as base64 strings (`inject(key)` in a test).
 * Lets pure packages (backend/core/*) test with binary fixtures such as grammar .wasm files without
 * importing `node:fs` themselves (dependency-cruiser `core-is-pure`).
 * @param {Record<string, string> | undefined} files key → path relative to the package directory
 */
function provideFiles(files) {
  if (!files) return {};
  return Object.fromEntries(
    Object.entries(files).map(([key, path]) => [
      key,
      readFileSync(resolvePath(process.cwd(), path)).toString('base64'),
    ]),
  );
}

/** @param {{ coverage?: boolean; coverageInclude?: string[]; provideFiles?: Record<string, string>; include?: string[] }} [options] */
export function unitConfig(options = {}) {
  return defineConfig({
    resolve,
    ssr,
    test: {
      provide: provideFiles(options.provideFiles),
      environment: 'node',
      include: options.include ?? ['src/**/*.test.ts', 'test/**/*.test.ts'],
      exclude: ['**/*.int.test.ts', '**/node_modules/**', '**/dist/**'],
      passWithNoTests: false,
      coverage: {
        enabled: options.coverage === true,
        provider: 'v8',
        include: options.coverageInclude ?? ['src/**/*.ts'],
        exclude: ['**/*.test.ts'],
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
