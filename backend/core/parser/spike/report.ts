// B1 result types (serialised to evaluation/reports/b1-resolver/*.json by the adapter) and the markdown
// report renderer. Pure.
import type { Agreement, Survival } from './hybrid.js';
import { round4, type ResolutionMetrics, UNRESOLVED_REASONS } from './metrics.js';

export interface IndexRun {
  mode: 'no-deps' | 'with-deps';
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  peakRssMb: number | null;
  indexBytes: number;
  documents: number;
  install: { ok: boolean; durationMs: number; note: string | null } | null;
  note: string | null;
}

export interface PrTimings {
  readMs: number;
  parseMs: number;
  resolveMs: number;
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
  resolvedSyntactic: number;
  external: number;
  unresolved: number;
  changedSymbols: number;
  reached: number;
  maxDepthReached: number;
  idSurvival: Survival;
  lineIdSurvival: Survival;
}

export interface AccuracySample extends Agreement {
  pr: number;
  headIndexMs: number;
}

export interface UnresolvedExample {
  path: string;
  line: number;
  callee: string;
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
  metrics: ResolutionMetrics;
  baseGraph: { nodesWithCallers: number; edges: number; buildMs: number };
  examples: UnresolvedExample[];
  /** Diagnostic: most frequent roots of UNRESOLVED call sites (absent in older result files). */
  topUnresolvedRoots?: { root: string; count: number }[];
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
const ms = (x: number) =>
  x >= 10_000
    ? `${(x / 1000).toFixed(0)} s`
    : x >= 1000
      ? `${(x / 1000).toFixed(1)} s`
      : `${Math.round(x)} ms`;
const int = (x: number) => x.toLocaleString('en-US');

export type Verdict = 'proceed' | 'proceed-with-mitigations' | 'stop-and-ask';

/** ADR 0002 decision rule on the UNRESOLVED rate. */
export const verdictFor = (unresolvedRate: number): Verdict =>
  unresolvedRate <= 0.15
    ? 'proceed'
    : unresolvedRate <= 0.3
      ? 'proceed-with-mitigations'
      : 'stop-and-ask';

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
    `| Files (TS/TSX/JS) | ${int(m.files)} (${m.filesTooLarge} over the size budget, ${m.filesWithSyntaxErrors} with syntax errors) |`,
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
  lines.push(
    `| EXTERNAL (excluded from the rate) | ${int(c.EXTERNAL)} (${pct(m.externalShare)} of all sites) |`,
  );
  lines.push(
    `| UNRESOLVED by reason | ${UNRESOLVED_REASONS.map((x) => `${x} ${int(c.byReason[x])}`).join(' · ')} |`,
  );
  lines.push(
    `| Full SCIP index | ${r.index.ok ? ms(r.index.durationMs) : `failed (${r.index.note ?? 'see JSON'})`}, peak RSS ${r.index.peakRssMb ?? '?'} MB, ${(r.index.indexBytes / 1e6).toFixed(1)} MB index, ${int(r.index.documents)} documents |`,
  );
  if (r.index.install)
    lines.push(
      `| Dependency install | ${r.index.install.ok ? 'ok' : 'failed'} in ${ms(r.index.install.durationMs)}${r.index.install.note ? ` — ${r.index.install.note}` : ''} |`,
    );
  lines.push(
    `| SCIP coverage | ${int(r.scipCoverage.covered)} of ${int(r.scipCoverage.files)} parsed files (${pct(r.scipCoverage.covered / Math.max(1, r.scipCoverage.files))}) are in an indexed TS project |`,
  );
  lines.push(
    `| Tree-sitter parse + extract | ${ms(r.parse.durationMs)} for ${(r.parse.bytes / 1e6).toFixed(1)} MB |`,
  );
  lines.push(`| Classification | ${ms(r.classifyMs)} |`);
  lines.push(
    `| Base call graph | ${int(r.baseGraph.edges)} edges into ${int(r.baseGraph.nodesWithCallers)} symbols, built in ${ms(r.baseGraph.buildMs)} |`,
  );
  lines.push('');
  if (r.prs.length > 0) {
    const totals = r.prs.map((p) => p.timings.totalMs);
    const sites = r.prs.reduce((n, p) => n + p.sites, 0);
    const unresolved = r.prs.reduce((n, p) => n + p.unresolved, 0);
    const carried = r.prs.reduce((n, p) => n + p.carried, 0);
    const surv = r.prs.reduce(
      (a, p) => ({
        before: a.before + p.idSurvival.before,
        survived: a.survived + p.idSurvival.survived,
      }),
      { before: 0, survived: 0 },
    );
    const lineSurv = r.prs.reduce(
      (a, p) => ({
        before: a.before + p.lineIdSurvival.before,
        survived: a.survived + p.lineIdSurvival.survived,
      }),
      { before: 0, survived: 0 },
    );
    lines.push(
      `**Hybrid PR-time cost (${r.prs.length} PRs)** — p50 ${ms(percentile(totals, 50))}, p95 ${ms(percentile(totals, 95))}, max ${ms(Math.max(...totals))}; changed-file sites ${int(sites)} (${pct(carried / Math.max(1, sites))} carried from the base, ${pct(unresolved / Math.max(1, sites))} UNRESOLVED); symbol-ID survival across each PR ${pct(surv.survived / Math.max(1, surv.before))} vs ${pct(lineSurv.survived / Math.max(1, lineSurv.before))} for line-based IDs.`,
      '',
    );
    lines.push(
      '| PR | Files (src) | Lines | Staleness | Read | Parse | Resolve | Traverse | Total | Changed → reached (max depth) |',
    );
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const p of r.prs) {
      lines.push(
        `| #${p.number} | ${p.changedFiles} (${p.changedSourceFiles}) | ${p.linesChanged} | ${p.stalenessCommits} | ${ms(p.timings.readMs)} | ${ms(p.timings.parseMs)} | ${ms(p.timings.resolveMs)} | ${ms(p.timings.traverseMs)} | ${ms(p.timings.totalMs)} | ${p.changedSymbols} → ${p.reached} (${p.maxDepthReached}) |`,
      );
    }
    lines.push('');
  }
  if (r.accuracy.length > 0) {
    lines.push('**Hybrid vs full index at the PR head (changed files only)**', '');
    lines.push(
      '| PR | Sites | Truth resolved in-repo | Same target | Same resolution class | Missed (hybrid UNRESOLVED) | Head index time |',
    );
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const a of r.accuracy) {
      lines.push(
        `| #${a.pr} | ${a.sites} | ${a.truthResolved} | ${a.sameTarget} (${pct(a.sameTarget / Math.max(1, a.truthResolved))}) | ${pct(a.sameResolution / Math.max(1, a.sites))} | ${a.missed} | ${ms(a.headIndexMs)} |`,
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
  if (r.examples.length > 0) {
    lines.push('<details><summary>Sampled UNRESOLVED call sites</summary>', '');
    lines.push('| Location | Callee | Reason |', '| --- | --- | --- |');
    for (const e of r.examples)
      lines.push(
        `| \`${e.path}:${e.line + 1}\` | \`${e.callee.replace(/\|/g, '\\|')}\` | ${e.reason} |`,
      );
    lines.push('', '</details>', '');
  }
  return lines.join('\n');
}

export function renderSummaryTable(results: readonly RepoSpikeResult[]): string {
  const lines = [
    '| Repo | Mode | Files | SCIP coverage | Call sites | SEMANTIC | SYNTACTIC | UNRESOLVED | EXTERNAL | Full index | Peak RSS | PR p95 | Verdict |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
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
      `| ${r.repo} | ${r.index.mode} | ${int(m.files)} | ${pct(r.scipCoverage.covered / Math.max(1, r.scipCoverage.files))} | ${int(m.callSites)} | ${pct(m.semanticRate)} | ${pct(m.syntacticRate)} | **${pct(m.unresolvedRate)}** | ${pct(m.externalShare)} | ${r.index.ok ? ms(r.index.durationMs) : 'failed'} | ${r.index.peakRssMb ?? '?'} MB | ${p95} | ${verdictFor(m.unresolvedRate)} |`,
    );
  }
  return lines.join('\n');
}

export const pooledUnresolvedRate = (results: readonly RepoSpikeResult[]) => {
  const u = results.reduce((n, r) => n + r.metrics.counts.UNRESOLVED, 0);
  const t = results.reduce(
    (n, r) =>
      n + r.metrics.counts.SEMANTIC + r.metrics.counts.SYNTACTIC + r.metrics.counts.UNRESOLVED,
    0,
  );
  return round4(t === 0 ? 0 : u / t);
};
