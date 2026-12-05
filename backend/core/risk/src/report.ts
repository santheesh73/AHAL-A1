// buildPredictionReport: impact + history + risk + tests → the contract PredictionReport (E10), the E11 graph and
// the input hash. Pure: what core cannot know (IDs, URLs, times, sha256) comes in through the input and context.
import type {
  AffectedItem,
  Evidence,
  GraphEdge as ContractGraphEdge,
  GraphNode,
  GraphResponse,
  PredictionReport,
  PredictionStatus,
  PredictionWarning,
  RepoTier,
  SymbolRef,
} from '@ahal/contracts';
import {
  buildReverseIndex,
  canonicalJson,
  compareStrings,
  type GraphSnapshot,
  type ReverseIndex,
} from '@ahal/core-graph';
import {
  toEvidence,
  toSymbolRef,
  type ContractContext,
  type DiffFile,
  type ImpactItem,
  type ImpactResult,
} from '@ahal/core-impact';

import { scoreRisk } from './score.js';
import { computeTerms, type HistoryInput, type RepoStats } from './terms.js';
import { selectTests, type TestSelectionConfig } from './tests.js';
import type { RiskWeights } from './weights.js';

export const MAX_REPORT_ITEMS = 50;
export const DEFAULT_GRAPH_LIMIT = 500;
/** Items whose risk is below this share of the top item's are collapsed out of `items` (FR-12). */
export const RELEVANCE_FLOOR = 0.05;
export const DEPTH_DECAY = 0.7;
export const PUBLIC_BOOST = 2;
/** `high_unresolved` warning from this many UNRESOLVED references in the affected set. */
export const HIGH_UNRESOLVED = 10;

export interface ReportContext extends ContractContext {
  /** `sha256:<64 hex>` of a UTF-8 string (the adapter supplies the hash; core stays crypto-free). */
  hash(text: string): string;
}

/** Report fields core cannot derive: identities, timing and links (set by the caller). */
export interface PredictionMeta {
  id: string;
  repoId: string;
  prId: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
  tier: RepoTier;
  status: PredictionStatus;
  createdAt: string;
  durationMs: number;
  checkRunUrl: string | null;
  commentUrl: string | null;
  /** Warnings found outside core (parse_timeout, over_budget, coverage_stale, …). */
  warnings?: readonly PredictionWarning[];
}

export interface BuildReportInput {
  meta: PredictionMeta;
  base: GraphSnapshot;
  head: GraphSnapshot;
  diff: readonly DiffFile[];
  impact: ImpactResult;
  history: HistoryInput | null;
  repoStats: RepoStats | null;
  weights: RiskWeights;
  tests: TestSelectionConfig;
  /** E11 node limit (lowest-ranked dropped first). */
  graphLimit?: number;
}

export interface BuildReportOutput {
  report: PredictionReport;
  graph: GraphResponse;
  inputHash: string;
}

/** One affected item before ranking. */
export interface RankedEntry {
  symbolId: string;
  name: string;
  kind: ImpactItem['kind'];
  file: string;
  line: number;
  depth: number;
  isChanged: boolean;
  isPublicSurface: boolean;
  source: 'STATIC' | 'HISTORY' | 'BOTH';
  /** Static evidence path (empty for HISTORY items and changed symbols). */
  path: ImpactItem['evidence'];
  /** Co-change link: partner file → changed file. */
  cochange: { changedFile: string; support: number; confidence: number } | null;
  risk: number;
}

/** Distinct direct dependents of a symbol: head graph, base graph for symbols only the base has. */
function inDegreeOf(head: ReverseIndex, base: ReverseIndex, headIds: ReadonlySet<string>) {
  return (id: string) =>
    new Set(((headIds.has(id) ? head : base).incoming.get(id) ?? []).map((e) => e.src)).size;
}

/** item risk = (1 + direct dependents) × 0.7^depth × (2 for public surface) [× co-change confidence]. */
export const itemRisk = (inDegree: number, depth: number, isPublic: boolean, confidence = 1) =>
  (1 + inDegree) * DEPTH_DECAY ** depth * (isPublic ? PUBLIC_BOOST : 1) * confidence;

const compareEntries = (a: RankedEntry, b: RankedEntry) =>
  b.risk - a.risk || a.depth - b.depth || compareStrings(a.symbolId, b.symbolId);

const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1) || p;

/**
 * Static items plus missing co-change partners, ranked by risk (desc), then depth, then symbol ID; then the weaker
 * co-change partners (`history.partners`), by confidence, support and path, as unranked-risk tail entries.
 */
export function rankEntries(
  impact: ImpactResult,
  history: HistoryInput | null,
  base: GraphSnapshot,
  head: GraphSnapshot,
): RankedEntry[] {
  const headIds = new Set(head.symbols.map((s) => s.id));
  const degree = inDegreeOf(buildReverseIndex(head.edges), buildReverseIndex(base.edges), headIds);
  const entries: RankedEntry[] = [...impact.changed, ...impact.affected].map((i) => ({
    symbolId: i.symbolId,
    name: i.name,
    kind: i.kind,
    file: i.file,
    line: i.line,
    depth: i.depth,
    isChanged: i.isChanged,
    isPublicSurface: i.isPublicSurface,
    source: 'STATIC',
    path: i.evidence,
    cochange: null,
    risk: itemRisk(degree(i.symbolId), i.depth, i.isPublicSurface),
  }));
  const partners = [...(history?.missingPartners ?? [])].sort(
    (a, b) =>
      b.confidence - a.confidence ||
      b.support - a.support ||
      compareStrings(a.partner, b.partner) ||
      compareStrings(a.file, b.file),
  );
  // A changed file is not a missing partner; a partner already present as an item is confirmed, never duplicated.
  const changedFiles = new Set(impact.changed.map((e) => e.file));
  const seen = new Set<string>();
  for (const p of partners) {
    if (seen.has(p.partner) || changedFiles.has(p.partner)) continue;
    seen.add(p.partner);
    const link = { changedFile: p.file, support: p.support, confidence: p.confidence };
    // Already statically affected: the first such item (by depth, ID) is confirmed by history too.
    const statics = entries
      .filter((e) => e.file === p.partner && e.source === 'STATIC' && !e.isChanged)
      .sort((a, b) => a.depth - b.depth || compareStrings(a.symbolId, b.symbolId));
    if (statics.length > 0) {
      statics[0]!.source = 'BOTH';
      statics[0]!.cochange = link;
      continue;
    }
    if (entries.some((e) => e.symbolId === p.partner)) continue;
    entries.push({
      symbolId: p.partner,
      name: basename(p.partner),
      kind: 'file',
      file: p.partner,
      line: 1,
      depth: 1,
      isChanged: false,
      isPublicSurface: false,
      source: 'HISTORY',
      path: [],
      cochange: link,
      risk: itemRisk(degree(p.partner), 1, false, p.confidence),
    });
  }
  entries.sort(compareEntries);
  // Weak partners: files that changed with the changed files before, below the history term's thresholds. They come
  // after every risk-ranked item (risk 0, so they are never listed as report items) and extend the graph ranking.
  const known = new Set([...entries.map((e) => e.file), ...changedFiles]);
  const weak = [...(history?.partners ?? [])].sort(
    (a, b) =>
      b.confidence - a.confidence ||
      b.support - a.support ||
      compareStrings(a.partner, b.partner) ||
      compareStrings(a.file, b.file),
  );
  for (const p of weak) {
    if (known.has(p.partner)) continue;
    known.add(p.partner);
    entries.push({
      symbolId: p.partner,
      name: basename(p.partner),
      kind: 'file',
      file: p.partner,
      line: 1,
      depth: 1,
      isChanged: false,
      isPublicSurface: false,
      source: 'HISTORY',
      path: [],
      cochange: { changedFile: p.file, support: p.support, confidence: p.confidence },
      risk: 0,
    });
  }
  return entries;
}

const fileRef = (file: string, ctx: ContractContext): SymbolRef =>
  toSymbolRef({ symbol: file, file, line: 1 }, ctx);

/** Static path first, then the co-change link (a BOTH item shows both reasons). */
function evidenceOf(e: RankedEntry, ctx: ContractContext): Evidence[] {
  const out = e.path.map((p) => toEvidence(p, ctx));
  if (e.cochange)
    out.push({
      edgeKind: 'cochange',
      resolution: null,
      from: fileRef(e.file, ctx),
      to: fileRef(e.cochange.changedFile, ctx),
      cochange: { support: e.cochange.support, confidence: e.cochange.confidence },
    });
  return out;
}

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

function warningsFor(meta: PredictionMeta, impact: ImpactResult): PredictionWarning[] {
  const out = new Map<string, PredictionWarning>();
  for (const w of meta.warnings ?? []) if (!out.has(w.code)) out.set(w.code, w);
  if (impact.unresolved.count >= HIGH_UNRESOLVED && !out.has('high_unresolved'))
    out.set('high_unresolved', {
      code: 'high_unresolved',
      message: `${impact.unresolved.count} references in the affected code could not be resolved; the blast radius may be larger than shown`,
    });
  if (meta.tier === 'low_history' && !out.has('low_history'))
    out.set('low_history', {
      code: 'low_history',
      message: 'This repository has little history (< 500 commits): history-based signals are weak',
    });
  return [...out.values()].sort((a, b) => compareStrings(a.code, b.code));
}

/** Sorted by `key`, ties by the canonical row, so equal multisets give equal lists. */
const byKey = <T>(items: readonly T[] | undefined, key: (t: T) => string): T[] | undefined =>
  items &&
  items
    .map((t) => ({ t, k: key(t), c: canonicalJson(t) }))
    .sort((a, b) => compareStrings(a.k, b.k) || compareStrings(a.c, b.c))
    .map((x) => x.t);

/**
 * The canonical bytes `inputHash` covers: everything the report's content depends on — the analysis inputs plus the
 * meta fields that change content (tier, warnings) — and nothing that varies per run (IDs, times, URLs). Input
 * lists whose order does not matter are sorted, so a reordered but equal input hashes the same.
 */
export function predictionInputText(input: BuildReportInput): string {
  const { history, tests } = input;
  return canonicalJson({
    v: 2,
    base: input.base,
    head: input.head,
    diff: byKey(input.diff, (f) => `${f.path}\0${f.oldPath}`),
    impact: input.impact,
    history: history && {
      missingPartners: byKey(history.missingPartners, (p) => `${p.file}\0${p.partner}`),
      files: byKey(history.files, (f) => f.file),
      ...(history.partners
        ? { partners: byKey(history.partners, (p) => `${p.file}\0${p.partner}`) }
        : {}),
    },
    repoStats: input.repoStats,
    weights: input.weights,
    tests: {
      ...tests,
      manifests: byKey(tests.manifests, (m) => m.dir),
      coverage: byKey(tests.coverage, (c) => `${c.testFile}\0${c.file}`),
      workspace: tests.workspace && {
        ...tests.workspace,
        affectedDirs: byKey(tests.workspace.affectedDirs, (d) => d),
      },
    },
    tier: input.meta.tier,
    warnings: byKey(input.meta.warnings, (w) => `${w.code}\0${w.message}`) ?? [],
    graphLimit: input.graphLimit ?? DEFAULT_GRAPH_LIMIT,
  });
}

export function buildPredictionReport(
  input: BuildReportInput,
  ctx: ReportContext,
): BuildReportOutput {
  const { meta, impact } = input;
  const graphLimit = input.graphLimit ?? DEFAULT_GRAPH_LIMIT;
  if (!Number.isInteger(graphLimit) || graphLimit < 1)
    throw new RangeError('graphLimit must be a positive integer');

  const selection = selectTests({
    ...input.tests,
    base: input.base,
    head: input.head,
    impact,
    diff: input.diff,
  });
  const risk = scoreRisk(
    computeTerms({
      impact,
      diff: input.diff,
      history: input.history,
      repoStats: input.repoStats,
      testedChanged: selection.testedChanged,
    }),
    input.weights,
  );

  const entries = rankEntries(impact, input.history, input.base, input.head);
  const maxRisk = entries.reduce((m, e) => Math.max(m, e.risk), 0);
  const gapIds = new Set(selection.gaps.map((g) => g.symbolId));
  const itemId = (e: RankedEntry) => ctx.itemId(e.symbolId);

  // Small tolerance: a risk exactly at the floor (e.g. 0.7 vs 0.05 × 14) must not fall out through float rounding.
  const floor = RELEVANCE_FLOOR * maxRisk * (1 - 1e-9);
  const relevant = entries.filter((e) => e.isChanged || (e.risk > 0 && e.risk >= floor));
  const items: AffectedItem[] = relevant.slice(0, MAX_REPORT_ITEMS).map((e, i) => ({
    id: itemId(e),
    rank: i + 1,
    kind: e.kind,
    ref: toSymbolRef({ symbol: e.symbolId, file: e.file, line: e.line }, ctx),
    depth: e.depth,
    source: e.source,
    isChanged: e.isChanged,
    isPublicSurface: e.isPublicSurface,
    evidence: evidenceOf(e, ctx),
    dismissed: null,
  }));

  // E11: every entry (not floored), lowest-ranked dropped beyond the limit.
  const shown = entries.slice(0, graphLimit);
  const nodeOf = new Map(shown.map((e) => [e.symbolId, itemId(e)]));
  const nodes: GraphNode[] = shown.map((e) => ({
    id: itemId(e),
    label: e.name,
    kind: e.kind,
    ref: toSymbolRef({ symbol: e.symbolId, file: e.file, line: e.line }, ctx),
    depth: e.depth,
    source: e.source,
    isChanged: e.isChanged,
    isPublicSurface: e.isPublicSurface,
    riskContribution: maxRisk > 0 ? round4(e.risk / maxRisk) : 0,
    hasTestGap: gapIds.has(e.symbolId),
  }));
  // A co-change edge ends at the first changed symbol of the changed file (file nodes are not shown when the file's
  // symbols are).
  const changedNodeOfFile = new Map<string, string>();
  for (const e of [...shown]
    .filter((x) => x.isChanged)
    .sort((a, b) => compareStrings(a.symbolId, b.symbolId)))
    if (!changedNodeOfFile.has(e.file)) changedNodeOfFile.set(e.file, nodeOf.get(e.symbolId)!);
  const edgeMap = new Map<string, Omit<ContractGraphEdge, 'id'>>();
  for (const e of shown) {
    for (const p of e.path) {
      const source = nodeOf.get(p.from.symbol);
      const target = nodeOf.get(p.to.symbol);
      if (!source || !target || source === target) continue;
      edgeMap.set(`${source}\0${target}\0${p.edgeKind}`, {
        source,
        target,
        edgeKind: p.edgeKind,
        impactSource: 'STATIC',
        resolution: p.resolution,
      });
    }
    if (e.cochange) {
      const source = nodeOf.get(e.symbolId)!;
      const target = changedNodeOfFile.get(e.cochange.changedFile);
      if (target && target !== source)
        edgeMap.set(`${source}\0${target}\0cochange`, {
          source,
          target,
          edgeKind: 'cochange',
          impactSource: 'HISTORY',
          resolution: null,
        });
    }
  }
  const sortedEdges = [...edgeMap.entries()].sort((a, b) => compareStrings(a[0], b[0]));
  const width = Math.max(4, String(sortedEdges.length).length);
  const edges: ContractGraphEdge[] = sortedEdges.map(([, e], i) => ({
    id: `edge_${String(i + 1).padStart(width, '0')}`,
    ...e,
  }));

  const inputHash = ctx.hash(predictionInputText(input));
  const report: PredictionReport = {
    id: meta.id,
    repoId: meta.repoId,
    prId: meta.prId,
    prNumber: meta.prNumber,
    baseSha: meta.baseSha,
    headSha: meta.headSha,
    inputHash,
    status: meta.status,
    tier: meta.tier,
    createdAt: meta.createdAt,
    durationMs: meta.durationMs,
    risk,
    summary: null,
    items,
    itemsTotal: entries.filter((e) => e.isChanged || e.risk > 0).length,
    tests: selection.tests,
    testGaps: selection.gaps.map((g) => ({
      ref: toSymbolRef({ symbol: g.symbolId, file: g.file, line: g.line }, ctx),
      kind: g.kind,
    })),
    unresolved: {
      count: impact.unresolved.count,
      byReason: { ...impact.unresolved.byReason },
      samples: impact.unresolved.samples.slice(0, 20).map((s) => ({
        ref: toSymbolRef(s, ctx),
        reason: s.reason,
      })),
    },
    warnings: warningsFor(meta, impact),
    checkRunUrl: meta.checkRunUrl,
    commentUrl: meta.commentUrl,
  };
  const graph: GraphResponse = {
    predictionId: meta.id,
    nodes,
    edges,
    totalNodes: entries.length,
    truncated: entries.length > shown.length,
  };
  return { report, graph, inputHash };
}
