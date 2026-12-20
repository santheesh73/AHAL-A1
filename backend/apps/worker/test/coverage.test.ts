import { describe, expect, it, vi } from 'vitest';

// The store is faked: what is tested is which upload the worker chooses for a base commit.
const uploads: { id: string; commitSha: string; uploadedAt: string }[] = [];
vi.mock('@ahal/db', () => ({
  withTenant: (_db: unknown, _tenant: string, fn: (tx: unknown) => unknown) => fn({}),
  coverageUploadsAt: (_tx: unknown, _repo: string, shas: readonly string[]) =>
    Promise.resolve(
      uploads
        .filter((u) => shas.includes(u.commitSha))
        .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || b.id.localeCompare(a.id)),
    ),
  coverageEntries: (_tx: unknown, uploadId: string) =>
    Promise.resolve([{ testFile: `test/${uploadId}.test.ts`, file: 'src/a.ts', ranges: [[1, 2]] }]),
}));

const { coverageAtBase, COVERAGE_ANCESTRY } = await import('../src/jobs/coverage.js');

const sha = (c: string) => c.repeat(40);
const DAY = 86_400;

function pick(ancestry: string[], times: Record<string, number> = {}, baseTime = 100 * DAY) {
  let asked = 0;
  return coverageAtBase({} as never, 'inst_1', 'repo_1', {
    files: ['src/a.ts'],
    ancestors: (limit) => {
      asked = limit;
      return Promise.resolve(ancestry);
    },
    commitTime: (s) => Promise.resolve(times[s] ?? baseTime),
    baseTime,
  }).then((r) => ({ r, asked }));
}

describe('coverageAtBase', () => {
  it('takes the upload of the commit nearest the base, whatever the upload order', async () => {
    uploads.length = 0;
    // The nearer ancestor (b) was uploaded first; a later upload exists for an older ancestor (c)
    // and for a commit after the base (f, not in the ancestry).
    uploads.push(
      { id: 'b1', commitSha: sha('b'), uploadedAt: '2026-12-01' },
      { id: 'c1', commitSha: sha('c'), uploadedAt: '2026-12-05' },
      { id: 'f1', commitSha: sha('f'), uploadedAt: '2026-12-09' },
    );
    const { r, asked } = await pick([sha('a'), sha('b'), sha('c')]);
    expect(asked).toBe(COVERAGE_ANCESTRY);
    expect(r?.entries[0]?.testFile).toBe('test/b1.test.ts');
  });

  it('takes the latest rerun of the same commit', async () => {
    uploads.length = 0;
    uploads.push(
      { id: 'b1', commitSha: sha('b'), uploadedAt: '2026-12-01' },
      { id: 'b2', commitSha: sha('b'), uploadedAt: '2026-12-02' },
    );
    const { r } = await pick([sha('a'), sha('b')]);
    expect(r?.entries[0]?.testFile).toBe('test/b2.test.ts');
  });

  it('is null without an upload in the ancestry, and stale past 14 days', async () => {
    uploads.length = 0;
    uploads.push({ id: 'f1', commitSha: sha('f'), uploadedAt: '2026-12-09' });
    expect((await pick([sha('a'), sha('b')])).r).toBeNull();
    uploads.push({ id: 'b1', commitSha: sha('b'), uploadedAt: '2026-12-01' });
    expect((await pick([sha('a'), sha('b')], { [sha('b')]: 100 * DAY - 14 * DAY })).r?.stale).toBe(
      false,
    );
    expect(
      (await pick([sha('a'), sha('b')], { [sha('b')]: 100 * DAY - 14 * DAY - 1 })).r?.stale,
    ).toBe(true);
  });
});
