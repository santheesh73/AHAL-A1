import type { UserConfig } from 'vitest/config';

export declare function unitConfig(options?: {
  coverage?: boolean;
  /** Globs counted for coverage (default: every .ts file under src). */
  coverageInclude?: string[];
  /** key → package-relative path; tests read them with `inject(key)` as base64. */
  provideFiles?: Record<string, string>;
  include?: string[];
}): UserConfig;
export declare function integrationConfig(): UserConfig;
