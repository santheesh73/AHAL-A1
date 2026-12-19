// Coverage for test selection (B11, ADR 0021): the newest upload (S05) whose commit is the PR's base commit or one of
// its ancestors (hard rule 5: never coverage of code after the base), restricted to the files the diff touched.
import { coverageCandidates, coverageEntries, withTenant, type DbClient } from '@ahal/db';
import { COVERAGE_STALE_DAYS } from '@ahal/indexer';

/** Uploads considered, newest first: older ones are about as stale as the repository's history allows. */
const CANDIDATES = 30;

export async function coverageAtBase(
  db: DbClient,
  tenant: string,
  repoId: string,
  input: {
    files: readonly string[];
    isAncestor: (sha: string) => Promise<boolean>;
    commitTime: (sha: string) => Promise<number>;
    /** Committer time (epoch seconds) of the base commit. */
    baseTime: number;
  },
): Promise<{
  entries: { testFile: string; file: string; ranges: [number, number][] }[];
  stale: boolean;
} | null> {
  const candidates = await withTenant(db, tenant, (tx) =>
    coverageCandidates(tx, repoId, CANDIDATES),
  );
  for (const c of candidates) {
    if (!(await input.isAncestor(c.commitSha))) continue;
    const entries = await withTenant(db, tenant, (tx) => coverageEntries(tx, c.id, input.files));
    const age = input.baseTime - (await input.commitTime(c.commitSha));
    return {
      entries: entries.map((e) => ({
        ...e,
        ranges: e.ranges.map(([s, end]) => [s, end] as [number, number]),
      })),
      stale: age > COVERAGE_STALE_DAYS * 86_400,
    };
  }
  return null;
}
