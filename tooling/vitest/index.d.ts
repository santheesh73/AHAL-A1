import type { UserConfig } from 'vitest/config';

export declare function unitConfig(options?: {
  coverage?: boolean;
  /** Globs counted for coverage (default: every .ts file under src). */
  coverageInclude?: string[];
  /** key → package-relative path; tests read them with `inject(key)` as base64. */
  provideFiles?: Record<string, string>;
  /** key → package-relative directory; tests read `JSON.parse(inject(key))` as `{ path: text }`. */
  provideTrees?: Record<string, string>;
  include?: string[];
}): UserConfig;
export declare function integrationConfig(): UserConfig;
/** Unit and integration tests in one run, failing under `lines` % line coverage of src. */
export declare function coverageRunConfig(options: {
  lines: number;
  /** Extra globs left out of coverage (entry points, barrels). */
  coverageExclude?: string[];
}): UserConfig;
