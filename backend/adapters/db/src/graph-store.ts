// Graph snapshot storage (ADR 0010). A snapshot is stored either in full or as a delta on a base snapshot
// (`symbols` / `edges` rows carry an `op`); chains are capped, so loading replays at most MAX_DELTA_CHAIN deltas.
// Only symbol IDs, names, paths, line ranges, edge facts and a hash are stored — never source text.
import { createHash } from 'node:crypto';

import {
  applyDelta,
  canonicalJson,
  diffGraphs,
  normalizeSnapshot,
  type GraphDelta,
  type GraphEdge,
  type GraphSnapshot,
  type GraphSymbol,
} from '@ahal/core-graph';

import type { TenantTx } from './tenant.js';

/** A new full snapshot is written once a chain would exceed this many deltas. */
export const MAX_DELTA_CHAIN = 20;
const BATCH = 20_000;

export interface Repo {
  id: string;
  fullName: string;
  defaultBranch: string;
}

export async function upsertRepo(tx: TenantTx, repo: Repo): Promise<void> {
  await tx.query(
    `INSERT INTO repos (id, full_name, default_branch) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, default_branch = EXCLUDED.default_branch`,
    [repo.id, repo.fullName, repo.defaultBranch],
  );
}

/** sha256 (hex) of the snapshot's canonical bytes; the commit SHA is part of the identity, not the content. */
export const snapshotHash = (snapshot: GraphSnapshot): string =>
  createHash('sha256')
    .update(canonicalJson({ symbols: snapshot.symbols, edges: snapshot.edges }))
    .digest('hex');

export interface SaveSnapshotInput {
  repoId: string;
  snapshot: GraphSnapshot;
  /** Commit of an already stored snapshot to store this one as a delta against (when the chain allows). */
  baseCommitSha?: string;
  /** The base snapshot if the caller already holds it (saves a reload). */
  base?: GraphSnapshot;
  /** Built with SCIP that succeeded (true) or structural only (false); omitted → unknown. */
  semantic?: boolean;
}

export interface SavedSnapshot {
  snapshotId: number;
  kind: 'full' | 'delta';
  chainDepth: number;
  /** Rows written to `symbols` plus `edges` (the delta size for a delta). */
  rows: number;
}

interface SnapshotRow {
  id: number;
  base_snapshot_id: number | null;
  chain_depth: number;
  commit_sha: string;
  symbol_count: number;
  edge_count: number;
  unresolved_count: number;
  snapshot_hash: string;
}

const SNAPSHOT_COLUMNS =
  'id::int AS id, base_snapshot_id::int AS base_snapshot_id, chain_depth, commit_sha, symbol_count, edge_count, unresolved_count, snapshot_hash';

/** Whether a snapshot of `commitSha` is stored, and how it was built (`semantic`, null when unknown). */
export async function storedSnapshotInfo(
  tx: TenantTx,
  repoId: string,
  commitSha: string,
): Promise<{ semantic: boolean | null } | null> {
  const { rows } = await tx.query<{ semantic: boolean | null }>(
    'SELECT semantic FROM graph_snapshots WHERE repo_id = $1 AND commit_sha = $2',
    [repoId, commitSha],
  );
  return rows[0] ? { semantic: rows[0].semantic } : null;
}

async function findSnapshot(
  tx: TenantTx,
  repoId: string,
  commitSha: string,
): Promise<SnapshotRow | null> {
  const { rows } = await tx.query<SnapshotRow>(
    `SELECT ${SNAPSHOT_COLUMNS} FROM graph_snapshots WHERE repo_id = $1 AND commit_sha = $2`,
    [repoId, commitSha],
  );
  return rows[0] ?? null;
}

async function insertSymbols(
  tx: TenantTx,
  snapshotId: number,
  rows: readonly { symbol: GraphSymbol | string; op: 'add' | 'update' | 'remove' }[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const full = (r: (typeof chunk)[number]) => (typeof r.symbol === 'string' ? null : r.symbol);
    await tx.query(
      `INSERT INTO symbols (snapshot_id, symbol_id, op, name, kind, file, line_start, line_end, is_exported, is_test)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::int[], $9::bool[], $10::bool[])`,
      [
        snapshotId,
        chunk.map((r) => (typeof r.symbol === 'string' ? r.symbol : r.symbol.id)),
        chunk.map((r) => r.op),
        chunk.map((r) => full(r)?.name ?? null),
        chunk.map((r) => full(r)?.kind ?? null),
        chunk.map((r) => full(r)?.file ?? null),
        chunk.map((r) => full(r)?.lineStart ?? null),
        chunk.map((r) => full(r)?.lineEnd ?? null),
        chunk.map((r) => full(r)?.isExported ?? null),
        chunk.map((r) => full(r)?.isTest ?? null),
      ],
    );
  }
}

async function insertEdges(
  tx: TenantTx,
  snapshotId: number,
  rows: readonly { edge: GraphEdge; op: 'add' | 'remove' }[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    await tx.query(
      `INSERT INTO edges (snapshot_id, src_symbol, dst_symbol, kind, resolution, reason, line, op)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::text[])`,
      [
        snapshotId,
        chunk.map((r) => r.edge.src),
        chunk.map((r) => r.edge.dst),
        chunk.map((r) => r.edge.kind),
        chunk.map((r) => r.edge.resolution),
        chunk.map((r) => r.edge.reason),
        chunk.map((r) => r.edge.line),
        chunk.map((r) => r.op),
      ],
    );
  }
}

/**
 * Stores a snapshot, as a delta on `baseCommitSha` when that snapshot exists and its chain has room, otherwise
 * in full. Idempotent per (repo, commit): a second save of the same commit throws (unique constraint).
 */
export async function saveSnapshot(tx: TenantTx, input: SaveSnapshotInput): Promise<SavedSnapshot> {
  const { repoId } = input;
  // Stored snapshots are canonical: sorted, de-duplicated, hashed over exactly what a load reproduces.
  const snapshot = normalizeSnapshot(
    input.snapshot.commitSha,
    input.snapshot.symbols,
    input.snapshot.edges,
  );
  const baseRow = input.baseCommitSha ? await findSnapshot(tx, repoId, input.baseCommitSha) : null;
  const asDelta = baseRow !== null && baseRow.chain_depth < MAX_DELTA_CHAIN;
  let delta: GraphDelta | null = null;
  if (asDelta) {
    const base = input.base ?? (await loadSnapshot(tx, repoId, baseRow.commit_sha));
    if (!base) throw new Error(`base snapshot ${baseRow.commit_sha} could not be loaded`);
    // `loadSnapshot` replays the stored chain, so the delta must be computed against exactly what is stored.
    if (
      input.base &&
      snapshotHash(normalizeSnapshot(base.commitSha, base.symbols, base.edges)) !==
        baseRow.snapshot_hash
    )
      throw new Error(`the supplied base differs from the stored snapshot ${baseRow.commit_sha}`);
    delta = diffGraphs(base, snapshot);
  }
  const chainDepth = asDelta ? baseRow.chain_depth + 1 : 0;
  const { rows } = await tx.query<{ id: number }>(
    `INSERT INTO graph_snapshots
       (repo_id, commit_sha, base_snapshot_id, chain_depth, symbol_count, edge_count, unresolved_count, snapshot_hash,
        semantic)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::int AS id`,
    [
      repoId,
      snapshot.commitSha,
      asDelta ? baseRow.id : null,
      chainDepth,
      snapshot.symbols.length,
      snapshot.edges.length,
      snapshot.edges.filter((e) => e.resolution === 'UNRESOLVED').length,
      snapshotHash(snapshot),
      input.semantic ?? null,
    ],
  );
  const snapshotId = rows[0]!.id;
  if (delta) {
    const symbolRows = [
      ...delta.addedSymbols.map((symbol) => ({ symbol, op: 'add' as const })),
      ...delta.updatedSymbols.map((symbol) => ({ symbol, op: 'update' as const })),
      ...delta.removedSymbols.map((symbol) => ({ symbol, op: 'remove' as const })),
    ];
    const edgeRows = [
      ...delta.addedEdges.map((edge) => ({ edge, op: 'add' as const })),
      ...delta.removedEdges.map((edge) => ({ edge, op: 'remove' as const })),
    ];
    await insertSymbols(tx, snapshotId, symbolRows);
    await insertEdges(tx, snapshotId, edgeRows);
    return { snapshotId, kind: 'delta', chainDepth, rows: symbolRows.length + edgeRows.length };
  }
  await insertSymbols(
    tx,
    snapshotId,
    snapshot.symbols.map((symbol) => ({ symbol, op: 'add' })),
  );
  await insertEdges(
    tx,
    snapshotId,
    snapshot.edges.map((edge) => ({ edge, op: 'add' })),
  );
  return {
    snapshotId,
    kind: 'full',
    chainDepth,
    rows: snapshot.symbols.length + snapshot.edges.length,
  };
}

interface SymbolRow {
  symbol_id: string;
  op: 'add' | 'update' | 'remove';
  name: string | null;
  kind: GraphSymbol['kind'] | null;
  file: string | null;
  line_start: number | null;
  line_end: number | null;
  is_exported: boolean | null;
  is_test: boolean | null;
}

interface EdgeRow {
  src_symbol: string;
  dst_symbol: string | null;
  kind: GraphEdge['kind'];
  resolution: GraphEdge['resolution'];
  reason: GraphEdge['reason'];
  line: number;
  op: 'add' | 'remove';
}

const toSymbol = (r: SymbolRow): GraphSymbol => ({
  id: r.symbol_id,
  name: r.name!,
  kind: r.kind!,
  file: r.file!,
  lineStart: r.line_start!,
  lineEnd: r.line_end!,
  isExported: r.is_exported!,
  isTest: r.is_test!,
});

const toEdge = (r: EdgeRow): GraphEdge => ({
  src: r.src_symbol,
  dst: r.dst_symbol,
  kind: r.kind,
  resolution: r.resolution,
  reason: r.reason,
  line: r.line,
});

/** Reconstructs the snapshot stored for `commitSha`, or null when there is none. Verifies counts and hash. */
export async function loadSnapshot(
  tx: TenantTx,
  repoId: string,
  commitSha: string,
): Promise<GraphSnapshot | null> {
  const { rows: chain } = await tx.query<SnapshotRow>(
    `WITH RECURSIVE chain AS (
       SELECT ${SNAPSHOT_COLUMNS} FROM graph_snapshots WHERE repo_id = $1 AND commit_sha = $2
       UNION ALL
       SELECT g.id::int, g.base_snapshot_id::int, g.chain_depth, g.commit_sha, g.symbol_count, g.edge_count,
              g.unresolved_count, g.snapshot_hash
       FROM graph_snapshots g JOIN chain c ON g.id = c.base_snapshot_id
     )
     SELECT * FROM chain ORDER BY chain_depth ASC`,
    [repoId, commitSha],
  );
  if (chain.length === 0) return null;
  if (chain[0]!.chain_depth !== 0)
    throw new Error(`snapshot chain of ${commitSha} has no full snapshot`);

  let current: GraphSnapshot | null = null;
  for (const link of chain) {
    const [symbolRows, edgeRows] = await Promise.all([
      tx.query<SymbolRow>(
        `SELECT symbol_id, op, name, kind, file, line_start, line_end, is_exported, is_test
         FROM symbols WHERE snapshot_id = $1 ORDER BY symbol_id`,
        [link.id],
      ),
      tx.query<EdgeRow>(
        `SELECT src_symbol, dst_symbol, kind, resolution, reason, line, op
         FROM edges WHERE snapshot_id = $1 ORDER BY src_symbol, kind, dst_symbol, line`,
        [link.id],
      ),
    ]);
    if (link.chain_depth === 0) {
      current = normalizeSnapshot(
        link.commit_sha,
        symbolRows.rows.map(toSymbol),
        edgeRows.rows.map(toEdge),
      );
      continue;
    }
    const delta: GraphDelta = {
      addedSymbols: symbolRows.rows.filter((r) => r.op === 'add').map(toSymbol),
      updatedSymbols: symbolRows.rows.filter((r) => r.op === 'update').map(toSymbol),
      removedSymbols: symbolRows.rows.filter((r) => r.op === 'remove').map((r) => r.symbol_id),
      addedEdges: edgeRows.rows.filter((r) => r.op === 'add').map(toEdge),
      removedEdges: edgeRows.rows.filter((r) => r.op === 'remove').map(toEdge),
    };
    current = applyDelta(current!, delta, link.commit_sha);
  }
  const target = chain[chain.length - 1]!;
  const result = current!;
  if (
    result.symbols.length !== target.symbol_count ||
    result.edges.length !== target.edge_count ||
    snapshotHash(result) !== target.snapshot_hash
  )
    throw new Error(`stored snapshot for ${commitSha} is corrupt (count or hash mismatch)`);
  return result;
}
