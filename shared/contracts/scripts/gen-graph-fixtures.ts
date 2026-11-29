// Deterministic generator for mocks/E11/large.json (500 nodes) and mocks/E11/truncated.json.
// Run: pnpm --filter @ahal/contracts gen:graph-fixtures. Same seed → byte-identical output.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { GraphEdge, GraphNode, GraphResponse, ItemKind } from '../src/index.js';

export const SEED = 0x5eed_a4a1;
const PREDICTION_ID = 'pred_01JDAAB3C4'; // PR #463 "Move cart totals to integer cents" (E08 default)
const REPO = 'team-ragnarok/storefront';
const HEAD_SHORT = '3dbaf9a2'; // sha1("head:463"), as in mocks/E08/default.json
const NODE_COUNT = 500;
const CHANGED_COUNT = 8;
const TRUNCATED_LIMIT = 50;

/** mulberry32 PRNG — small, fast, deterministic. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const base32 = (n: number, width: number) => {
  let s = '';
  for (let i = 0; i < width; i++) {
    s = CROCKFORD[n % 32]! + s;
    n = Math.floor(n / 32);
  }
  return s;
};

const AREAS = [
  'cart',
  'billing',
  'orders',
  'checkout',
  'catalog',
  'search',
  'shipping',
  'accounts',
  'pricing',
  'promotions',
  'web/components',
  'web/pages',
  'api/routes',
  'jobs',
  'admin',
];
const VERBS = [
  'get',
  'build',
  'apply',
  'compute',
  'render',
  'load',
  'sync',
  'format',
  'validate',
  'resolve',
  'update',
  'create',
];
const NOUNS = [
  'Total',
  'Invoice',
  'Order',
  'Cart',
  'Price',
  'Discount',
  'Tax',
  'Shipment',
  'Product',
  'Account',
  'Refund',
  'Coupon',
  'Quote',
  'Summary',
  'Line',
];
const KINDS: ItemKind[] = [
  'function',
  'function',
  'function',
  'method',
  'class',
  'export',
  'component',
  'route',
  'job',
];

export function generateLargeGraph(seed = SEED): GraphResponse {
  const rand = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const used = new Set<string>();

  const makeSymbol = (kind: ItemKind) => {
    for (;;) {
      const area = pick(AREAS);
      const noun = pick(NOUNS);
      let label: string;
      if (kind === 'route')
        label = `${pick(['GET', 'POST', 'PATCH', 'DELETE'])} /${area.split('/').pop()}/${noun.toLowerCase()}s`;
      else if (kind === 'component')
        label = `${noun}${pick(['Card', 'Panel', 'Row', 'List', 'Badge'])}`;
      else if (kind === 'class')
        label = `${noun}${pick(['Service', 'Repository', 'Calculator', 'Builder'])}`;
      else if (kind === 'job') label = `${pick(VERBS)}${noun}sJob`;
      else if (kind === 'method') label = `${noun}Service.${pick(VERBS)}${noun}`;
      else label = `${pick(VERBS)}${noun}`;
      const ext = kind === 'component' ? 'tsx' : 'ts';
      const file = `src/${area}/${label
        .replace(/[^A-Za-z]/g, '')
        .replace(/^./, (c) => c.toLowerCase())
        .slice(0, 24)}.${ext}`;
      const symbol = `${file}#${label}`;
      if (used.has(symbol)) continue;
      used.add(symbol);
      const line = 1 + Math.floor(rand() * 400);
      return {
        label,
        ref: {
          symbol,
          file,
          line,
          url: `https://github.com/${REPO}/blob/${HEAD_SHORT}/${file}#L${line}`,
        },
      };
    }
  };

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const byDepth: GraphNode[][] = [[], [], [], [], [], [], []];
  let edgeSeq = 0;
  const addEdge = (source: string, target: string, edgeKind: GraphEdge['edgeKind']) => {
    const cochange = edgeKind === 'cochange';
    edges.push({
      id: `edge_${String(++edgeSeq).padStart(4, '0')}`,
      source,
      target,
      edgeKind,
      impactSource: cochange ? 'HISTORY' : 'STATIC',
      resolution: cochange
        ? null
        : rand() < 0.85
          ? 'SEMANTIC'
          : rand() < 0.7
            ? 'SYNTACTIC'
            : 'UNRESOLVED',
    });
  };

  for (let i = 0; i < CHANGED_COUNT; i++) {
    const kind = pick(['function', 'function', 'class', 'method'] as const);
    const { label, ref } = makeSymbol(kind);
    const node: GraphNode = {
      id: `node_${label.replace(/[^A-Za-z0-9_]/g, '_')}`,
      label,
      kind,
      ref,
      depth: 0,
      source: 'STATIC',
      isChanged: true,
      isPublicSurface: false,
      riskContribution: Number((0.85 + rand() * 0.15).toFixed(2)),
      hasTestGap: rand() < 0.4,
    };
    nodes.push(node);
    byDepth[0]!.push(node);
  }

  // Depth distribution for the 492 affected items (wider in the middle, like real blast radii).
  const DEPTH_WEIGHTS = [0, 0.22, 0.28, 0.22, 0.14, 0.09, 0.05];
  for (let i = 0; nodes.length < NODE_COUNT; i++) {
    const r = rand();
    let depth = 1;
    for (let acc = 0, d = 1; d <= 6; d++) {
      acc += DEPTH_WEIGHTS[d]!;
      if (r <= acc) {
        depth = d;
        break;
      }
    }
    while (byDepth[depth - 1]!.length === 0) depth--;
    const s = rand();
    const source = depth === 1 && s < 0.15 ? 'HISTORY' : s < 0.3 ? 'BOTH' : 'STATIC';
    const kind = source === 'HISTORY' ? 'file' : pick(KINDS);
    const { label, ref } = makeSymbol(kind);
    const node: GraphNode = {
      id: `item_01JDB${base32(i, 5)}`,
      label,
      kind,
      ref,
      depth,
      source,
      isChanged: false,
      isPublicSurface: kind === 'route' || (kind === 'export' && rand() < 0.5),
      riskContribution: Number(Math.max(0.01, (1 - depth / 7) * (0.3 + rand() * 0.7)).toFixed(2)),
      hasTestGap: false,
    };
    nodes.push(node);
    byDepth[depth]!.push(node);
    const parent = pick(byDepth[depth - 1]!);
    if (source === 'HISTORY') {
      addEdge(node.id, pick(byDepth[0]!).id, 'cochange');
    } else {
      const edgeKind =
        kind === 'route'
          ? 'route'
          : kind === 'component'
            ? 'render'
            : rand() < 0.8
              ? 'call'
              : 'import';
      addEdge(node.id, parent.id, edgeKind);
      if (source === 'BOTH') addEdge(node.id, pick(byDepth[0]!).id, 'cochange');
    }
  }
  // De-duplicate parallel edges of the same kind (can happen for cochange).
  const seen = new Set<string>();
  const unique = edges.filter((e) => {
    const k = `${e.source}>${e.target}>${e.edgeKind}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return {
    predictionId: PREDICTION_ID,
    nodes,
    edges: unique,
    totalNodes: nodes.length,
    truncated: false,
  };
}

/** Applies the E11 `limit` rule: lowest-ranked nodes are dropped first; changed symbols are always kept. */
export function truncateGraph(graph: GraphResponse, limit: number): GraphResponse {
  const ranked = [...graph.nodes].sort(
    (a, b) =>
      Number(b.isChanged) - Number(a.isChanged) ||
      b.riskContribution - a.riskContribution ||
      a.id.localeCompare(b.id),
  );
  const keep = new Set(ranked.slice(0, limit).map((n) => n.id));
  const nodes = graph.nodes.filter((n) => keep.has(n.id));
  const edges = graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target));
  return {
    ...graph,
    nodes,
    edges,
    totalNodes: graph.totalNodes,
    truncated: graph.totalNodes > nodes.length,
  };
}

const envelope = (body: GraphResponse, etag: string) =>
  `${JSON.stringify({ status: 200, headers: { ETag: etag }, body }, null, 2)}\n`;

export function renderGraphFixtures(): Record<'large' | 'truncated', string> {
  const large = generateLargeGraph();
  return {
    large: envelope(large, `"${PREDICTION_ID}-graph-d6-all-500"`),
    truncated: envelope(
      truncateGraph(large, TRUNCATED_LIMIT),
      `"${PREDICTION_ID}-graph-d6-all-${TRUNCATED_LIMIT}"`,
    ),
  };
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'mocks', 'E11');
  mkdirSync(outDir, { recursive: true });
  for (const [state, text] of Object.entries(renderGraphFixtures())) {
    writeFileSync(join(outDir, `${state}.json`), text);
    console.log(`wrote mocks/E11/${state}.json`);
  }
}
