// B1 result types (serialised to evaluation/reports/b1-resolver/*.json by the adapter) and the markdown
// report renderer. Pure. Results never contain source text: call sites are reported as path:line + shape +
// identifier name.
import type { Agreement, Survival } from './hybrid.js';
import {
  round4,
  type AreaBreakdown,
  UNRESOLVED_REASONS,
  unresolvedRateOf,
  type ResolutionCounts,
  type ResolutionMetrics,
} from './metrics.js';

export type SpikeMode = 'no-deps' | 'with-deps';

export interface IndexRun {
  mode: SpikeMode;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  /** Peak RSS of the scip-typescript child process. */
  peakRssMb: number | null;
  indexBytes: number;
  documents: number;
  projects: number;
  install: { ok: boolean; durationMs: number; note: string | null } | null;
  note: string | null;
}

export interface PrTimings {
  /** git diff + reading changed files (blobs prefetched, so local reads). */
  readMs: number;
  parseMs: number;
  resolveMs: number;
  changedSymbolsMs: number;
  traverseMs: number;
  totalMs: number;
}

export interface PrSample {
  number: number;
  sha: string;
  parent: string;
  /** Commits between the base snapshot and the PR's parent (snapshot staleness). */
  stalenessCommits: number;
  changedFiles: number;
  changedSourceFiles: number;
  linesChanged: number;
  timings: PrTimings;
  sites: number;
  carried: number;
  resolvedFresh: number;
  external: number;
  unresolved: number;
  changedSymbols: number;
  reached: number;
  maxDepthReached: number;
  /** All declarations of modified/renamed files (full IDs incl. path). */
  idSurvival: Survival;
  /** Only declarations the PR edited in place. */
  touchedIdSurvival: Survival;
  lineIdSurvival: Survival;
}

export interface AccuracySample extends Agreement {
  pr: number;
  headIndexMs: number;
}

export interface UnresolvedExample {
  path: string;
  line: number;
  shape: string;
  /** Identifier at the call (`json` in `res.status(400).json()`), never the expression text. */
  name: string | null;
  reason: string;
}

export interface RepoSpikeResult {
  repo: string;
  url: string;
  /** Pinned benchmark commit (evaluation/repos.yaml). */
  pinned: string;
  /** Commit the base snapshot was built at (parent of the oldest sampled PR). */
  baseCommit: string;
  index: IndexRun;
  parse: { durationMs: number; files: number; bytes: number };
  /** Parsed files that have a SCIP document (were part of an indexed TypeScript project). */
  scipCoverage: { files: number; covered: number };
  classifyMs: number;
  /** Whole base snapshot: SCIP + read + parse + decode + classify + graph (install excluded). */
  snapshotTotalMs: number;
  /** Peak RSS of the runner process (decode, parse, classify, graph) — the SCIP child is measured separately. */
  runnerPeakRssMb: number;
  metrics: ResolutionMetrics;
  baseGraph: { nodesWithCallers: number; edges: number; buildMs: number };
  examples: UnresolvedExample[];
  /** Diagnostic: most frequent roots of UNRESOLVED call sites. */
  topUnresolvedRoots?: { root: string; count: number }[];
  /** Diagnostic: where UNRESOLVED sites cluster, by directory. */
  unresolvedAreas?: AreaBreakdown[];
  prs: PrSample[];
  accuracy: AccuracySample[];
}

export const percentile = (values: readonly number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
};

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const ratio = (n: number, d: number) => (d === 0 ? 0 : n / d);
const ms = (x: number) =>
  x >= 10_000
    ? `${(x / 1000).toFixed(0)} s`
    : x >= 1000
      ? `${(x / 1000).toFixed(1)} s`
      : `${Math.round(x)} ms`;
/** Thousands separators without Intl (locale-independent). */
export const int = (x: number) => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const sum = <T>(xs: readonly T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);

export type Verdict = 'proceed' | 'proceed-with-mitigations' | 'stop-and-ask';

/** ADR 0002-resolver decision rule on the UNRESOLVED rate. */
export const verdictFor = (unresolvedRate: number): Verdict =>
  unresolvedRate <= 0.15
    ? 'proceed'
    : unresolvedRate <= 0.3
      ? 'proceed-with-mitigations'
      : 'stop-and-ask';

/** UNRESOLVED share of a PR set's changed-file sites, with the same in-repo denominator as the full index. */
export const prUnresolvedRate = (prs: readonly PrSample[]) =>
  ratio(
    sum(prs, (p) => p.unresolved),
    sum(prs, (p) => p.sites - p.external),
  );

const survivalPct = (prs: readonly PrSample[], pick: (p: PrSample) => Survival) =>
  pct(
    ratio(
      sum(prs, (p) => pick(p).survived),
      sum(prs, (p) => pick(p).before),
    ),
  );

export function renderRepoSection(r: RepoSpikeResult): string {
  const m = r.metrics;
  const c = m.counts;
  const lines: string[] = [];
  lines.push(`### ${r.repo} — ${r.index.mode}`, '');
  lines.push(
    `Base snapshot \`${r.baseCommit.slice(0, 12)}\` (pinned \`${r.pinned.slice(0, 12)}\`), ${r.url}`,
    '',
  );
  lines.push('| Measure | Value |', '| --- | --- |');
  lines.push(
    `| Files (TS/TSX/JS) | ${int(m.files)} (${m.filesTooLarge} over the parse budget, ${m.filesWithSyntaxErrors} with syntax errors) |`,
  );
  lines.push(`| Symbols (declarations) | ${int(m.symbols)} |`);
  lines.push(
    `| Call sites | ${int(m.callSites)} (calls ${int(m.byKind.call)}, new ${int(m.byKind.new)}, JSX ${int(m.byKind.jsx)}) |`,
  );
  lines.push(`| Route registrations | ${int(m.routes)} |`);
  lines.push(
    `| Dynamic imports | ${int(m.dynamicImports.literal)} literal, ${int(m.dynamicImports.computed)} computed |`,
  );
  lines.push(`| SEMANTIC | ${int(c.SEMANTIC)} (${pct(m.semanticRate)} of in-repo) |`);
  lines.push(`| SYNTACTIC | ${int(c.SYNTACTIC)} (${pct(m.syntacticRate)} of in-repo) |`);
  lines.push(`| **UNRESOLVED** | **${int(c.UNRESOLVED)} (${pct(m.unresolvedRate)} of in-repo)** |`);
  const cls = (x: ResolutionCounts) =>
    `${pct(unresolvedRateOf(x))} (${int(x.UNRESOLVED)} of ${int(x.SEMANTIC + x.SYNTACTIC + x.UNRESOLVED)})`;
  lines.push(
    `| UNRESOLVED by file class | product code ${cls(m.byFileClass.source)} · test files ${cls(m.byFileClass.test)} |`,
  );
  lines.push(
    `| EXTERNAL (excluded from the rate) | ${int(c.EXTERNAL)} (${pct(m.externalShare)} of all sites) |`,
  );
  lines.push(
    `| UNRESOLVED by reason | ${UNRESOLVED_REASONS.map((x) => `${x} ${int(c.byReason[x])}`).join(' · ')} |`,
  );
  lines.push(
    `| SCIP coverage | ${int(r.scipCoverage.covered)} of ${int(r.scipCoverage.files)} parsed files (${pct(ratio(r.scipCoverage.covered, r.scipCoverage.files))}) are in an indexed TS project |`,
  );
  lines.push(
    `| Full SCIP index | ${r.index.ok ? ms(r.index.durationMs) : `failed (${r.index.note ?? 'see JSON'}) — not used`}, ${r.index.projects} projects, peak RSS ${r.index.peakRssMb ?? '?'} MB, ${(r.index.indexBytes / 1e6).toFixed(1)} MB index, ${int(r.index.documents)} documents |`,
  );
  if (r.index.install) {
    lines.push(
      `| Dependency install | ${r.index.install.ok ? 'ok' : 'failed'} in ${ms(r.index.install.durationMs)}${r.index.install.note ? ` — ${r.index.install.note}` : ''} |`,
    );
  }
  lines.push(
    `| Tree-sitter parse + extract | ${ms(r.parse.durationMs)} for ${(r.parse.bytes / 1e6).toFixed(1)} MB |`,
  );
  lines.push(`| Classification | ${ms(r.classifyMs)} |`);
  lines.push(
    `| Base call graph | ${int(r.baseGraph.edges)} edges into ${int(r.baseGraph.nodesWithCallers)} symbols, built in ${ms(r.baseGraph.buildMs)} |`,
  );
  lines.push(
    `| Whole base snapshot (excl. install) | ${ms(r.snapshotTotalMs)}; runner peak RSS ${int(r.runnerPeakRssMb)} MB |`,
  );
  lines.push('');
  if (r.prs.length > 0) {
    const totals = r.prs.map((p) => p.timings.totalMs);
    const sites = sum(r.prs, (p) => p.sites);
    lines.push(
      `**Hybrid PR-time cost (${r.prs.length} most recent eligible PRs)** — p50 ${ms(percentile(totals, 50))}, p95 ${ms(percentile(totals, 95))}, max ${ms(Math.max(...totals))}. Changed-file sites ${int(sites)}: ${pct(
        ratio(
          sum(r.prs, (p) => p.carried),
          sites,
        ),
      )} carried from the base; UNRESOLVED ${pct(prUnresolvedRate(r.prs))} of in-repo (same denominator as the full index). Symbol-ID survival: ${survivalPct(r.prs, (p) => p.touchedIdSurvival)} of declarations edited in place keep their ID (${survivalPct(r.prs, (p) => p.idSurvival)} of all declarations in changed files; line-based IDs: ${survivalPct(r.prs, (p) => p.lineIdSurvival)}).`,
      '',
    );
    lines.push(
      '| PR | Files (src) | Lines | Staleness | Read | Parse | Resolve | Changed syms | Traverse | Total | Changed → reached (max depth) |',
    );
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const p of r.prs) {
      const t = p.timings;
      lines.push(
        `| #${p.number} | ${p.changedFiles} (${p.changedSourceFiles}) | ${int(p.linesChanged)} | ${p.stalenessCommits} | ${ms(t.readMs)} | ${ms(t.parseMs)} | ${ms(t.resolveMs)} | ${ms(t.changedSymbolsMs)} | ${ms(t.traverseMs)} | ${ms(t.totalMs)} | ${p.changedSymbols} → ${p.reached} (${p.maxDepthReached}) |`,
      );
    }
    lines.push('');
  }
  if (r.accuracy.length > 0) {
    lines.push(
      '**Hybrid vs the full two-tier pipeline at the PR head** (changed files; the reference is a fresh SCIP index of the head, not ground truth)',
      '',
    );
    lines.push(
      '| PR | Sites | Reference resolved in-repo | Same target | Fresh (not carried) same target | Same resolution class | Missed | Head index |',
    );
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const a of r.accuracy) {
      lines.push(
        `| #${a.pr} | ${a.sites} | ${a.truthResolved} | ${a.sameTarget} (${pct(ratio(a.sameTarget, a.truthResolved))}) | ${a.freshSameTarget}/${a.freshTruthResolved} (${pct(ratio(a.freshSameTarget, a.freshTruthResolved))}) | ${pct(ratio(a.sameResolution, a.sites))} | ${a.missed} | ${ms(a.headIndexMs)} |`,
      );
    }
    lines.push('');
  }
  if (r.topUnresolvedRoots && r.topUnresolvedRoots.length > 0) {
    lines.push(
      `**Most frequent UNRESOLVED roots:** ${r.topUnresolvedRoots.map((x) => `\`${x.root}\` ${int(x.count)}`).join(' · ')}`,
      '',
    );
  }
  if (r.unresolvedAreas && r.unresolvedAreas.length > 0) {
    lines.push(
      '**Where UNRESOLVED sites cluster (directory, unresolved of in-repo, top reason):**',
      '',
    );
    lines.push(
      '| Area | UNRESOLVED | In-repo | Rate | Top reason |',
      '| --- | --- | --- | --- | --- |',
    );
    for (const a of r.unresolvedAreas) {
      lines.push(
        `| \`${a.area}\` | ${int(a.unresolved)} | ${int(a.inRepo)} | ${pct(ratio(a.unresolved, a.inRepo))} | ${a.topReason ?? '—'} |`,
      );
    }
    lines.push('');
  }
  if (r.examples.length > 0) {
    lines.push('<details><summary>Sampled UNRESOLVED call sites</summary>', '');
    lines.push('| Location | Shape | Name | Reason |', '| --- | --- | --- | --- |');
    for (const e of r.examples) {
      lines.push(
        `| \`${e.path}:${e.line + 1}\` | ${e.shape} | ${e.name === null ? '—' : `\`${e.name}\``} | ${e.reason} |`,
      );
    }
    lines.push('', '</details>', '');
  }
  return lines.join('\n');
}

export function renderSummaryTable(results: readonly RepoSpikeResult[]): string {
  const lines = [
    '| Repo | Mode | Files | SCIP coverage | Call sites | SEMANTIC | SYNTACTIC | UNRESOLVED | UNRESOLVED (product code) | EXTERNAL | Full index | SCIP peak RSS | PR p95 | Verdict |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of results) {
    const m = r.metrics;
    const p95 = r.prs.length
      ? ms(
          percentile(
            r.prs.map((p) => p.timings.totalMs),
            95,
          ),
        )
      : '—';
    lines.push(
      `| ${r.repo} | ${r.index.mode} | ${int(m.files)} | ${pct(ratio(r.scipCoverage.covered, r.scipCoverage.files))} | ${int(m.callSites)} | ${pct(m.semanticRate)} | ${pct(m.syntacticRate)} | **${pct(m.unresolvedRate)}** | ${pct(unresolvedRateOf(m.byFileClass.source))} | ${pct(m.externalShare)} | ${r.index.ok ? ms(r.index.durationMs) : 'failed'} | ${r.index.peakRssMb ?? '?'} MB | ${p95} | ${verdictFor(m.unresolvedRate)} |`,
    );
  }
  return lines.join('\n');
}

/**
 * Pooled UNRESOLVED rate over the runs of one mode (each repo counted once). `scope` 'source' pools product
 * code only (test files excluded).
 */
export const pooledUnresolvedRate = (
  results: readonly RepoSpikeResult[],
  mode: SpikeMode,
  scope: 'all' | 'source' = 'all',
) => {
  const counts = results
    .filter((r) => r.index.mode === mode)
    .map((r) => (scope === 'all' ? r.metrics.counts : r.metrics.byFileClass.source));
  const u = sum(counts, (c) => c.UNRESOLVED);
  const t = sum(counts, (c) => c.SEMANTIC + c.SYNTACTIC + c.UNRESOLVED);
  return round4(ratio(u, t));
};
