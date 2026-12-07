import { describe, expect, it } from 'vitest';

import {
  base32,
  installationIdOf,
  InstallationIdSchema,
  predictionIdOf,
  PredictionIdSchema,
  pullRequestIdOf,
  PullRequestIdSchema,
  repoIdOf,
  RepoIdSchema,
  userIdOf,
  UserIdSchema,
} from '../src/index.js';

describe('deterministic GitHub IDs', () => {
  it('encodes fixed-width Crockford base32', () => {
    expect(base32(0n, 4)).toBe('0000');
    expect(base32(31n, 2)).toBe('0Z');
    expect(base32(32n, 2)).toBe('10');
    expect(() => base32(1024n, 2)).toThrow(/does not fit/);
    expect(() => base32(-1n, 2)).toThrow(/negative/);
  });

  it('matches the contract ID schemas', () => {
    expect(repoIdOf(1296269)).toBe('repo_0000017HWD');
    expect(RepoIdSchema.parse(repoIdOf(1296269))).toBeTruthy();
    expect(InstallationIdSchema.parse(installationIdOf(42))).toBe('inst_000000001A');
    expect(UserIdSchema.parse(userIdOf(583231))).toBe('usr_000000HSHZ');
    expect(PullRequestIdSchema.parse(pullRequestIdOf(1296269, 1347))).toBe('pr_0000017HWD0001A3');
    const pred = predictionIdOf('f'.repeat(64));
    expect(PredictionIdSchema.parse(pred)).toBe(pred);
    expect(pred).toHaveLength('pred_'.length + 26);
  });

  it('rejects non-positive GitHub IDs and short digests', () => {
    expect(() => repoIdOf(0)).toThrow();
    expect(() => pullRequestIdOf(1, 0)).toThrow();
    expect(() => predictionIdOf('abc')).toThrow();
  });

  it('is injective for repos and PRs (edge values)', () => {
    const repos = [1, 2, 31, 32, 1023, 1024, 2 ** 31, 2 ** 40, 2 ** 50 - 1];
    const numbers = [1, 2, 31, 32, 99_999, 2 ** 30 - 1];
    const prIds = new Set(repos.flatMap((r) => numbers.map((n) => pullRequestIdOf(r, n))));
    expect(prIds.size).toBe(repos.length * numbers.length);
    expect(new Set(repos.map(repoIdOf)).size).toBe(repos.length);
    expect(() => repoIdOf(2 ** 50)).toThrow(/does not fit/);
  });
});
