import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  canonicalJson,
  normalizeSnapshot,
  type GraphEdge,
  type GraphSnapshot,
  type GraphSymbol,
} from '@ahal/core-graph';

import {
  createDb,
  createTenantSchema,
  loadSnapshot,
  MAX_DELTA_CHAIN,
  migrate,
  migrateTenant,
  saveSnapshot,
  snapshotHash,
  storedSnapshotInfo,
  upsertRepo,
  withTenant,
  type DbClient,
} from './index.js';

const TENANT_A = 'inst_01JD8Y3A1B2C';
const TENANT_B = 'inst_01JD8Y3A1B2D';
const REPO = { id: 'repo_1', fullName: 'acme/shop', defaultBranch: 'main' };

const symbol = (n: number, extra: Partial<GraphSymbol> = {}): GraphSymbol => ({
  id: `src/f${n % 7}.ts#fn${n}`,
  name: `fn${n}`,
  kind: n % 5 === 0 ? 'method' : 'function',
  file: `src/f${n % 7}.ts`,
  lineStart: n * 3 + 1,
  lineEnd: n * 3 + 3,
  isExported: n % 2 === 0,
  isTest: false,
  ...extra,
});
const edge = (a: number, b: number | null, line: number): GraphEdge => ({
  src: symbol(a).id,
  dst: b === null ? null : symbol(b).id,
  kind: 'call',
  resolution: b === null ? 'UNRESOLVED' : 'SYNTACTIC',
  reason: b === null ? 'computed_call' : null,
  line,
});

/** A deterministic snapshot; `version` shifts which symbols and edges exist. */
function snapshot(sha: string, version: number): GraphSnapshot {
  const symbols: GraphSymbol[] = [];
  const edges: GraphEdge[] = [];
  for (let n = 0; n < 60 + version * 2; n++)
    symbols.push(n % 11 === version ? symbol(n, { lineEnd: n * 3 + 9 }) : symbol(n));
  for (let n = 1; n < 60; n++) {
    if ((n + version) % 9 !== 0) edges.push(edge(n, n - 1, n));
    if (n % 13 === version) edges.push(edge(n, null, n + 1));
  }
  return normalizeSnapshot(sha, symbols, edges);
}

describe('graph store against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 4 });
    await migrate(client);
    await createTenantSchema(client, TENANT_A);
    await createTenantSchema(client, TENANT_B);
    await withTenant(client, TENANT_A, (tx) => upsertRepo(tx, REPO));
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('is idempotent: migrating a tenant again applies nothing', async () => {
    await expect(migrateTenant(client, TENANT_A)).resolves.toEqual([]);
  });

  it('round-trips a full snapshot and three chained deltas byte for byte', async () => {
    const versions = [0, 1, 2, 3].map((v) => snapshot(`sha${v}`, v));
    await withTenant(client, TENANT_A, async (tx) => {
      const saved = [];
      for (const [i, snap] of versions.entries())
        saved.push(
          await saveSnapshot(tx, {
            repoId: REPO.id,
            snapshot: snap,
            ...(i > 0 ? { baseCommitSha: versions[i - 1]!.commitSha } : {}),
          }),
        );
      expect(saved.map((s) => [s.kind, s.chainDepth])).toEqual([
        ['full', 0],
        ['delta', 1],
        ['delta', 2],
        ['delta', 3],
      ]);
      // A delta is smaller than the whole snapshot.
      expect(saved[3]!.rows).toBeLessThan(saved[0]!.rows);
    });
    await withTenant(client, TENANT_A, async (tx) => {
      for (const snap of versions) {
        const loaded = await loadSnapshot(tx, REPO.id, snap.commitSha);
        expect(canonicalJson(loaded)).toBe(canonicalJson(snap));
      }
      expect(await loadSnapshot(tx, REPO.id, 'missing')).toBeNull();
    });
  });

  it('records how a snapshot was built: semantic true, false, or null when not given', async () => {
    const REPO4 = { id: 'repo_sem', fullName: 'acme/sem', defaultBranch: 'main' };
    await withTenant(client, TENANT_A, async (tx) => {
      await upsertRepo(tx, REPO4);
      expect(await storedSnapshotInfo(tx, REPO4.id, 's0')).toBeNull();
      await saveSnapshot(tx, { repoId: REPO4.id, snapshot: snapshot('s0', 0), semantic: true });
      await saveSnapshot(tx, { repoId: REPO4.id, snapshot: snapshot('s1', 1), semantic: false });
      await saveSnapshot(tx, { repoId: REPO4.id, snapshot: snapshot('s2', 2) });
      expect(await storedSnapshotInfo(tx, REPO4.id, 's0')).toEqual({ semantic: true });
      expect(await storedSnapshotInfo(tx, REPO4.id, 's1')).toEqual({ semantic: false });
      expect(await storedSnapshotInfo(tx, REPO4.id, 's2')).toEqual({ semantic: null });
      // Scoped to the repo.
      expect(await storedSnapshotInfo(tx, REPO.id, 's0')).toBeNull();
    });
  });

  it('starts a new full snapshot once the delta chain reaches its cap', async () => {
    const REPO2 = { id: 'repo_chain', fullName: 'acme/chain', defaultBranch: 'main' };
    await withTenant(client, TENANT_A, async (tx) => {
      await upsertRepo(tx, REPO2);
      const kinds: string[] = [];
      let previous: GraphSnapshot | null = null;
      for (let i = 0; i <= MAX_DELTA_CHAIN + 1; i++) {
        const snap = snapshot(`chain${i}`, i % 5);
        const saved = await saveSnapshot(tx, {
          repoId: REPO2.id,
          snapshot: snap,
          ...(previous ? { baseCommitSha: previous.commitSha, base: previous } : {}),
        });
        kinds.push(`${saved.kind}:${saved.chainDepth}`);
        previous = snap;
      }
      expect(kinds[0]).toBe('full:0');
      expect(kinds[MAX_DELTA_CHAIN]).toBe(`delta:${MAX_DELTA_CHAIN}`);
      expect(kinds[MAX_DELTA_CHAIN + 1]).toBe('full:0');
      const last = await loadSnapshot(tx, REPO2.id, `chain${MAX_DELTA_CHAIN + 1}`);
      expect(canonicalJson(last)).toBe(
        canonicalJson(snapshot(`chain${MAX_DELTA_CHAIN + 1}`, (MAX_DELTA_CHAIN + 1) % 5)),
      );
    });
  });

  it('isolates tenants: B sees none of A`s data and cannot reach A`s schema by name', async () => {
    await withTenant(client, TENANT_B, async (tx) => {
      expect((await tx.query('SELECT count(*)::int AS n FROM graph_snapshots')).rows[0].n).toBe(0);
      expect(await loadSnapshot(tx, REPO.id, 'sha0')).toBeNull();
    });
    // search_path is transaction-local: nothing leaks to the next transaction on the same connection.
    const { rows } = await client.pool.query<{ search_path: string }>('SHOW search_path');
    expect(rows[0]!.search_path).not.toMatch(/tenant_/);
    // Without a tenant scope the tables do not exist.
    await expect(client.pool.query('SELECT 1 FROM graph_snapshots')).rejects.toThrow(
      /does not exist/,
    );
  });

  it('refuses a tenant that has no schema instead of falling through to public', async () => {
    await expect(
      withTenant(client, 'inst_01JD8Y3A1B2E', (tx) => tx.query('SELECT 1')),
    ).rejects.toThrow(/does not exist/);
    await expect(migrateTenant(client, 'inst_01JD8Y3A1B2E')).rejects.toThrow(/does not exist/);
    const { rows } = await client.pool.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('symbols', 'edges', 'repos', 'tenant_migrations')",
    );
    expect(rows).toEqual([]);
  });

  it('refuses a delta whose supplied base is not the stored snapshot', async () => {
    const REPO3 = { id: 'repo_base', fullName: 'acme/base', defaultBranch: 'main' };
    await withTenant(client, TENANT_A, async (tx) => {
      await upsertRepo(tx, REPO3);
      await saveSnapshot(tx, { repoId: REPO3.id, snapshot: snapshot('b0', 0) });
      await expect(
        saveSnapshot(tx, {
          repoId: REPO3.id,
          snapshot: snapshot('b1', 1),
          baseCommitSha: 'b0',
          base: snapshot('b0', 2),
        }),
      ).rejects.toThrow(/supplied base differs/);
    });
  });

  it('rolls back a failed tenant transaction', async () => {
    await expect(
      withTenant(client, TENANT_B, async (tx) => {
        await upsertRepo(tx, { id: 'repo_tmp', fullName: 'x/y', defaultBranch: 'main' });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await withTenant(client, TENANT_B, async (tx) => {
      expect((await tx.query('SELECT count(*)::int AS n FROM repos')).rows[0].n).toBe(0);
    });
  });

  it('refuses a second snapshot for the same commit and detects tampering on load', async () => {
    await withTenant(client, TENANT_B, async (tx) => {
      await upsertRepo(tx, REPO);
      await saveSnapshot(tx, { repoId: REPO.id, snapshot: snapshot('dup', 1) });
    });
    await expect(
      withTenant(client, TENANT_B, (tx) =>
        saveSnapshot(tx, { repoId: REPO.id, snapshot: snapshot('dup', 1) }),
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
    await withTenant(client, TENANT_B, async (tx) => {
      await tx.query(
        'UPDATE symbols SET line_end = line_end + 1 WHERE symbol_id = (SELECT symbol_id FROM symbols LIMIT 1)',
      );
      await expect(loadSnapshot(tx, REPO.id, 'dup')).rejects.toThrow(/corrupt/);
    });
    expect(snapshotHash(snapshot('x', 1))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('stores no source text: tenant tables hold only ids, paths, names, lines, edge facts and hashes', async () => {
    const { rows } = await client.pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'tenant_inst_01jd8y3a1b2c' ORDER BY table_name, ordinal_position`,
    );
    const columns = rows.map((r) => `${r.table_name}.${r.column_name}`);
    expect(
      columns.filter((c) => /text|source|body|content|snippet|code/i.test(c.split('.')[1]!)),
    ).toEqual([]);
    expect(columns).toEqual(expect.arrayContaining(['edges.dst_symbol', 'symbols.line_start']));
    const idx = await client.pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'tenant_inst_01jd8y3a1b2c' AND tablename = 'edges'`,
    );
    expect(idx.rows.some((r) => /\(snapshot_id, dst_symbol\)/.test(r.indexdef))).toBe(true);
  });
});
