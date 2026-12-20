// Coverage store (B11, ADR 0021): per-test line coverage uploaded through S05 by the coverage-recorder Action.
// Repo-relative paths and line numbers only, never source. Read by analyze-pr for test selection, which only uses an
// upload whose commit is the base commit or one of its ancestors (hard rule 5).
import type { TenantTx } from './tenant.js';

export interface CoverageUploadRecord {
  id: string;
  repoId: string;
  commitSha: string;
  runner: 'vitest' | 'jest';
  runId: number | null;
  entries: readonly CoverageEntryRecord[];
}

export interface CoverageEntryRecord {
  testFile: string;
  file: string;
  ranges: readonly (readonly [number, number])[];
}

/** Entries per INSERT statement: keeps each statement's JSON parameter to a few MB. */
const INSERT_BATCH = 5_000;

/**
 * Stores one upload. Duplicate (testFile, file) pairs are merged by the caller's schema guarantees; a later pair
 * with the same key replaces the earlier one. Returns the number of entries stored.
 */
export async function saveCoverageUpload(
  tx: TenantTx,
  upload: CoverageUploadRecord,
  now: Date,
): Promise<number> {
  const byKey = new Map<string, CoverageEntryRecord>();
  for (const e of upload.entries) byKey.set(`${e.file}\0${e.testFile}`, e);
  const entries = [...byKey.values()];
  await tx.query(
    `INSERT INTO coverage_uploads (id, repo_id, commit_sha, runner, run_id, entries, uploaded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
    [
      upload.id,
      upload.repoId,
      upload.commitSha,
      upload.runner,
      upload.runId,
      entries.length,
      now.toISOString(),
    ],
  );
  for (let i = 0; i < entries.length; i += INSERT_BATCH) {
    const batch = entries.slice(i, i + INSERT_BATCH).map((e) => ({
      t: e.testFile,
      f: e.file,
      r: e.ranges.flatMap(([s, end]) => [s, end]),
    }));
    await tx.query(
      `INSERT INTO coverage_entries (upload_id, test_file, file, ranges)
       SELECT $1, e.t, e.f, e.r FROM jsonb_to_recordset($2::jsonb) AS e(t text, f text, r integer[])`,
      [upload.id, JSON.stringify(batch)],
    );
  }
  return entries.length;
}

export interface CoverageCandidate {
  id: string;
  commitSha: string;
  runner: 'vitest' | 'jest';
  entries: number;
  uploadedAt: string;
}

/** A repository's uploads, newest first. */
export async function coverageCandidates(
  tx: TenantTx,
  repoId: string,
  limit = 50,
): Promise<CoverageCandidate[]> {
  const { rows } = await tx.query<{
    id: string;
    commit_sha: string;
    runner: 'vitest' | 'jest';
    entries: number;
    uploaded_at: Date;
  }>(
    `SELECT id, commit_sha, runner, entries, uploaded_at FROM coverage_uploads
     WHERE repo_id = $1 ORDER BY uploaded_at DESC, id DESC LIMIT $2`,
    [repoId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    commitSha: r.commit_sha,
    runner: r.runner,
    entries: r.entries,
    uploadedAt: r.uploaded_at.toISOString(),
  }));
}

/**
 * Uploads for these commits, newest first per commit (reruns of the same commit: the latest wins). The worker passes
 * the base commit's ancestry, nearest first, and takes the first commit that has one (hard rule 5).
 */
export async function coverageUploadsAt(
  tx: TenantTx,
  repoId: string,
  commitShas: readonly string[],
): Promise<CoverageCandidate[]> {
  if (commitShas.length === 0) return [];
  const { rows } = await tx.query<{
    id: string;
    commit_sha: string;
    runner: 'vitest' | 'jest';
    entries: number;
    uploaded_at: Date;
  }>(
    `SELECT id, commit_sha, runner, entries, uploaded_at FROM coverage_uploads
     WHERE repo_id = $1 AND commit_sha = ANY($2::text[]) ORDER BY uploaded_at DESC, id DESC`,
    [repoId, commitShas],
  );
  return rows.map((r) => ({
    id: r.id,
    commitSha: r.commit_sha,
    runner: r.runner,
    entries: r.entries,
    uploadedAt: r.uploaded_at.toISOString(),
  }));
}

/**
 * The upload's entries, sorted by (file, testFile). With `files`, only entries for those source files (test selection
 * only needs the files a diff modified or removed lines in).
 */
export async function coverageEntries(
  tx: TenantTx,
  uploadId: string,
  files?: readonly string[],
): Promise<CoverageEntryRecord[]> {
  const { rows } = await tx.query<{ test_file: string; file: string; ranges: number[] }>(
    files
      ? `SELECT test_file, file, ranges FROM coverage_entries
         WHERE upload_id = $1 AND file = ANY($2::text[]) ORDER BY file, test_file`
      : `SELECT test_file, file, ranges FROM coverage_entries WHERE upload_id = $1 ORDER BY file, test_file`,
    files ? [uploadId, [...files]] : [uploadId],
  );
  return rows.map((r) => {
    const ranges: [number, number][] = [];
    for (let i = 0; i + 1 < r.ranges.length; i += 2) ranges.push([r.ranges[i]!, r.ranges[i + 1]!]);
    return { testFile: r.test_file, file: r.file, ranges };
  });
}
