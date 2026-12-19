import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addRepos,
  coverageCandidates,
  coverageEntries,
  createDb,
  migrate,
  registerInstallation,
  saveCoverageUpload,
  withTenant,
  type DbClient,
  type TenantTx,
} from './index.js';

const INST = { id: 'inst_000000001C', githubInstallationId: 44, accountLogin: 'team-ragnarok' };
const REPO = {
  id: 'repo_0000000009',
  githubRepoId: 9,
  fullName: 'team-ragnarok/storefront',
  defaultBranch: 'main',
};

describe('coverage store against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;
  const tenant = <T>(fn: (tx: TenantTx) => Promise<T>) => withTenant(client, INST.id, fn);

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
    await migrate(client);
    await registerInstallation(client, INST);
    await tenant((tx) => addRepos(tx, [REPO]));
  }, 120_000);

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('stores an upload, lists candidates newest first and reads entries back by file', async () => {
    const entries = Array.from({ length: 12_000 }, (_, i) => ({
      testFile: `test/t${i % 40}.test.ts`,
      file: `src/f${Math.floor(i / 40)}.ts`,
      ranges: [
        [1, 3],
        [10, 10 + (i % 7)],
      ] as [number, number][],
    }));
    // A duplicate (file, testFile) pair: the later one wins.
    entries.push({ testFile: 'test/t0.test.ts', file: 'src/f0.ts', ranges: [[5, 6]] });
    const stored = await tenant((tx) =>
      saveCoverageUpload(
        tx,
        {
          id: 'cov_00000000A1',
          repoId: REPO.id,
          commitSha: 'a'.repeat(40),
          runner: 'vitest',
          runId: 77,
          entries,
        },
        new Date('2026-12-01T00:00:00Z'),
      ),
    );
    expect(stored).toBe(12_000);
    await tenant((tx) =>
      saveCoverageUpload(
        tx,
        {
          id: 'cov_00000000A2',
          repoId: REPO.id,
          commitSha: 'b'.repeat(40),
          runner: 'jest',
          runId: null,
          entries: [],
        },
        new Date('2026-12-02T00:00:00Z'),
      ),
    );

    const candidates = await tenant((tx) => coverageCandidates(tx, REPO.id));
    expect(candidates).toEqual([
      {
        id: 'cov_00000000A2',
        commitSha: 'b'.repeat(40),
        runner: 'jest',
        entries: 0,
        uploadedAt: '2026-12-02T00:00:00.000Z',
      },
      {
        id: 'cov_00000000A1',
        commitSha: 'a'.repeat(40),
        runner: 'vitest',
        entries: 12_000,
        uploadedAt: '2026-12-01T00:00:00.000Z',
      },
    ]);

    const f0 = await tenant((tx) => coverageEntries(tx, 'cov_00000000A1', ['src/f0.ts']));
    expect(f0).toHaveLength(40);
    expect(f0[0]).toEqual({ testFile: 'test/t0.test.ts', file: 'src/f0.ts', ranges: [[5, 6]] });
    expect(f0[1]).toEqual({
      testFile: 'test/t1.test.ts',
      file: 'src/f0.ts',
      ranges: [
        [1, 3],
        [10, 11],
      ],
    });
    expect(await tenant((tx) => coverageEntries(tx, 'cov_00000000A1', []))).toEqual([]);
    expect(await tenant((tx) => coverageEntries(tx, 'cov_00000000A1'))).toHaveLength(12_000);
  });

  it('rejects malformed rows at the database', async () => {
    await expect(
      tenant((tx) =>
        saveCoverageUpload(
          tx,
          {
            id: 'bad',
            repoId: REPO.id,
            commitSha: 'a'.repeat(40),
            runner: 'vitest',
            runId: null,
            entries: [],
          },
          new Date(),
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});
