// @ahal/vitest-config — shared Vitest presets.
//
// - unit: node environment, excludes *.int.test.ts. `coverage: true` enforces the 90% line
//   threshold; only backend/core/* packages opt in (plan Section 10).
// - integration: only *.int.test.ts, long timeouts, files run one at a time.
import { readdirSync, readFileSync } from 'node:fs';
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

/**
 * Reads directory trees at config time and hands each to tests as a JSON string of
 * `{ '<relative/path>': '<utf-8 text>' }` (`JSON.parse(inject(key))`). Same purpose as `provideFiles`, for
 * golden fixtures. Paths use `/`, are sorted, and symlinks are skipped.
 * @param {Record<string, string> | undefined} trees key → directory relative to the package directory
 */
function provideTrees(trees) {
  if (!trees) return {};
  const walk = (root, dir, out) => {
    for (const entry of readdirSync(resolvePath(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(root, rel, out);
      else if (entry.isFile()) out[rel] = readFileSync(resolvePath(root, rel), 'utf8');
    }
  };
  return Object.fromEntries(
    Object.entries(trees).map(([key, path]) => {
      const root = resolvePath(process.cwd(), path);
      const files = {};
      walk(root, '', files);
      const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
      return [key, JSON.stringify(sorted)];
    }),
  );
}

/** @param {{ coverage?: boolean; coverageInclude?: string[]; provideFiles?: Record<string, string>; provideTrees?: Record<string, string>; include?: string[] }} [options] */
export function unitConfig(options = {}) {
  return defineConfig({
    resolve,
    ssr,
    test: {
      provide: { ...provideFiles(options.provideFiles), ...provideTrees(options.provideTrees) },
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

/**
 * Unit and integration tests in one run with coverage enforced (a deployable's services: `pnpm test:coverage`).
 * @param {{ lines: number; coverageExclude?: string[] }} options
 */
export function coverageRunConfig(options) {
  return defineConfig({
    resolve,
    ssr,
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      exclude: ['**/node_modules/**', '**/dist/**'],
      passWithNoTests: false,
      testTimeout: 120_000,
      hookTimeout: 180_000,
      fileParallelism: false,
      coverage: {
        enabled: true,
        provider: 'v8',
        include: ['src/**/*.ts'],
        exclude: ['**/*.test.ts', ...(options.coverageExclude ?? [])],
        reporter: ['text', 'text-summary'],
        thresholds: { lines: options.lines },
      },
    },
  });
}
