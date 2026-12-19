// Coverage for test selection (B11, ADR 0021): the upload (S05) for the commit nearest the PR's base among the base
// and its ancestors (hard rule 5: never coverage of code after the base), restricted to the files the diff touched.
// Nearest is by `git rev-list` order from the base, so the choice depends on the repository's history and the stored
// uploads, never on when they arrived relative to each other.
import { coverageEntries, coverageUploadsAt, withTenant, type DbClient } from '@ahal/db';
import { COVERAGE_STALE_DAYS } from '@ahal/indexer';

/** Ancestors of the base searched for an upload: about months of nightly runs on a busy repository. */
export const COVERAGE_ANCESTRY = 2_000;

export async function coverageAtBase(
  db: DbClient,
  tenant: string,
  repoId: string,
  input: {
    files: readonly string[];
    /** The base commit and its ancestors, nearest first. */
    ancestors: (limit: number) => Promise<string[]>;
    commitTime: (sha: string) => Promise<number>;
    /** Committer time (epoch seconds) of the base commit. */
    baseTime: number;
  },
): Promise<{
  entries: { testFile: string; file: string; ranges: [number, number][] }[];
  stale: boolean;
} | null> {
  const ancestry = await input.ancestors(COVERAGE_ANCESTRY);
  const uploads = await withTenant(db, tenant, (tx) => coverageUploadsAt(tx, repoId, ancestry));
  if (uploads.length === 0) return null;
  const newestByCommit = new Map<string, (typeof uploads)[number]>();
  for (const u of uploads) if (!newestByCommit.has(u.commitSha)) newestByCommit.set(u.commitSha, u);
  const sha = ancestry.find((s) => newestByCommit.has(s));
  if (!sha) return null;
  const chosen = newestByCommit.get(sha)!;
  const entries = await withTenant(db, tenant, (tx) => coverageEntries(tx, chosen.id, input.files));
  const age = input.baseTime - (await input.commitTime(sha));
  return {
    entries: entries.map((e) => ({
      ...e,
      ranges: e.ranges.map(([s, end]) => [s, end] as [number, number]),
    })),
    stale: age > COVERAGE_STALE_DAYS * 86_400,
  };
}
