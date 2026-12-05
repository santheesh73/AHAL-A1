// Golden report fixtures: `<case>/expected-report.json` next to B2's `expected.json`. Same pure `path → text` input
// as core-impact's fixtures; `fixture.json` may add `history`, `coverage`, `workspace` and `tier`.
import type { RepoTier } from '@ahal/contracts';
import { canonicalJson, compareStrings } from '@ahal/core-graph';
import { analyzeSources, applyUnifiedPatch, type FixtureCase } from '@ahal/core-impact';
import type { SourceFile, TsParser } from '@ahal/core-parser';

import { buildPredictionReport, type ReportContext } from './report.js';
import { repoStats, type HistoryInput } from './terms.js';
import type {
  CoverageEntry,
  PackageManager,
  PackageManifest,
  WorkspaceNarrowing,
} from './tests.js';
import { V0_HANDSET } from './weights.js';

/** The report-related part of `fixture.json`. */
export interface ReportFixtureConfig {
  history?: HistoryInput;
  coverage?: CoverageEntry[];
  workspace?: WorkspaceNarrowing;
  tier?: RepoTier;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The fields of a parsed `package.json` test selection reads; anything malformed is ignored, never guessed. */
export function manifestFromJson(dir: string, value: unknown): PackageManifest {
  const json = asRecord(value);
  const dependencies = ['dependencies', 'devDependencies', 'peerDependencies']
    .flatMap((k) => Object.keys(asRecord(json[k])))
    .sort(compareStrings);
  const scripts: Record<string, string> = {};
  for (const [k, v] of Object.entries(asRecord(json.scripts)))
    if (typeof v === 'string') scripts[k] = v;
  return { dir, dependencies: [...new Set(dependencies)], scripts };
}

export const manifestFromPackageJson = (dir: string, text: string): PackageManifest =>
  manifestFromJson(dir, JSON.parse(text));

/** Manifests and package manager of a `path → text` tree (lockfile name decides the manager). */
export function workspaceOfTree(tree: Readonly<Record<string, string>>): {
  manifests: PackageManifest[];
  packageManager: PackageManager | null;
} {
  const manifests = Object.keys(tree)
    .filter((p) => p === 'package.json' || p.endsWith('/package.json'))
    .sort(compareStrings)
    .map((p) =>
      manifestFromPackageJson(p.slice(0, Math.max(0, p.length - '/package.json'.length)), tree[p]!),
    );
  const packageManager: PackageManager | null =
    'pnpm-lock.yaml' in tree
      ? 'pnpm'
      : 'yarn.lock' in tree
        ? 'yarn'
        : 'package-lock.json' in tree
          ? 'npm'
          : null;
  return { manifests, packageManager };
}

/** FNV-1a over a string with a seed: a stable 32-bit value. */
function fnv(text: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * A deterministic stand-in context for goldens and unit tests: FNV-based item IDs and a `sha256:`-shaped hash that is
 * **not** sha256 (the adapters supply the real one).
 */
export const fixtureContext = (repo = 'acme/fixture', headSha = 'a'.repeat(40)): ReportContext => ({
  itemId: (symbolId) => {
    let out = '';
    for (let seed = 0; out.length < 16; seed++) {
      let v = fnv(symbolId, seed);
      for (let k = 0; k < 6; k++, v >>>= 5) out += CROCKFORD[v & 31];
    }
    return `item_${out.slice(0, 16)}`;
  },
  blobUrl: (file, line) =>
    `https://github.com/${repo}/blob/${headSha}/${file.split('/').map(encodeURIComponent).join('/')}#L${line}`,
  hash: (text) =>
    `sha256:${Array.from({ length: 8 }, (_, i) => fnv(text, i).toString(16).padStart(8, '0')).join('')}`,
});

export const FIXTURE_META = {
  id: 'pred_01JDA1P9Q8',
  repoId: 'repo_01JDA1P9Q8',
  prId: 'pr_01JDA1P9Q8',
  prNumber: 1,
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  status: 'completed',
  createdAt: '2026-12-05T00:00:00Z',
  durationMs: 0,
  checkRunUrl: null,
  commentUrl: null,
} as const;

const toFiles = (tree: Readonly<Record<string, string>>): SourceFile[] =>
  Object.entries(tree)
    .map(([path, text]) => ({ path, text }))
    .sort((a, b) => compareStrings(a.path, b.path));

/** Full report and graph of a fixture case (the adapter's contract test validates these against the schemas). */
export function reportOfFixture(
  c: FixtureCase,
  parser: TsParser,
  ctx: ReportContext = fixtureContext(),
) {
  const config = c.config as ReportFixtureConfig;
  const headTree = applyUnifiedPatch(c.repo, c.diff);
  const { result, base, head, diff } = analyzeSources({
    base: toFiles(c.repo),
    head: toFiles(headTree),
    diff: c.diff,
    parser,
    resolution: c.config,
  });
  return buildPredictionReport(
    {
      meta: { ...FIXTURE_META, tier: config.tier ?? 'full' },
      base,
      head,
      diff,
      impact: result,
      history: config.history ?? null,
      repoStats: repoStats(head),
      weights: V0_HANDSET,
      tests: {
        ...workspaceOfTree(headTree),
        ...(config.coverage ? { coverage: config.coverage } : {}),
        ...(config.workspace ? { workspace: config.workspace } : {}),
      },
    },
    ctx,
  );
}

/** `expected-report.json`: the reviewer-facing claims of the report, sorted-key JSON with a final newline. */
export function renderReportFixture(c: FixtureCase, parser: TsParser): string {
  const { report, graph } = reportOfFixture(c, parser);
  const symbolOf = new Map(graph.nodes.map((n) => [n.id, n.ref.symbol]));
  const view = {
    risk: report.risk,
    contributionsSum: report.risk.terms.reduce((s, t) => s + t.contribution, 0),
    items: report.items.map((i) => ({
      rank: i.rank,
      symbol: i.ref.symbol,
      kind: i.kind,
      depth: i.depth,
      source: i.source,
      isPublicSurface: i.isPublicSurface,
    })),
    itemsTotal: report.itemsTotal,
    tests: report.tests,
    testGaps: report.testGaps.map((g) => g.ref.symbol),
    unresolved: report.unresolved.count,
    warnings: report.warnings.map((w) => w.code),
    graph: {
      nodes: graph.nodes.map((n) => `${n.ref.symbol} (${n.riskContribution})`),
      edges: graph.edges.map(
        (e) => `${symbolOf.get(e.source)} -> ${symbolOf.get(e.target)} [${e.edgeKind}]`,
      ),
    },
    inputHash: report.inputHash,
  };
  return `${JSON.stringify(JSON.parse(canonicalJson(view)), null, 2)}\n`;
}
