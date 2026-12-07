// The contract's mock world in a real database (B7): one installation (team-ragnarok), its user, four repositories,
// the E08 pull requests with their analyses, the E10 reports with E11 graphs, the E14 backtest and the E15 settings
// and usage — all with the fixtures' own IDs and values, so the live API answers what the mocks show. Used by
// `pnpm db:seed:mock-world` (local development; refused in production) and the API's contract tests.
//
// Two reports are synthetic because the fixtures reference them without an E10 body: PR #463's prediction (E08, E11
// large) and PR #482's earlier push (E09). They are built from fixture reports with the E08/E09 numbers.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import {
  BacktestSchema,
  GraphResponseSchema,
  PredictionReportSchema,
  PullRequestSummarySchema,
  type GraphResponse,
  type PredictionReport,
  type PullRequestSummary,
} from '@ahal/contracts';

import type { DbClient } from './client.js';
import { tenantSchemaName } from './client.js';
import { addRepos, registerInstallation, savePrediction } from './github-store.js';
import { upsertUser } from './session-store.js';
import { withTenant, type TenantTx } from './tenant.js';

const require = createRequire(import.meta.url);

/** A fixture body: `mocks/<endpoint>/<state>.json`'s `body`. */
export function mockBody(endpoint: string, state: string): unknown {
  const file = require.resolve(`@ahal/contracts/mocks/${endpoint}/${state}.json`);
  return (JSON.parse(readFileSync(file, 'utf8')) as { body?: unknown }).body;
}

type Access = 'read' | 'maintain' | 'admin';

export interface MockRepo {
  id: string;
  githubRepoId: number;
  fullName: string;
  /** Defaults to main. */
  defaultBranch?: string;
  private: boolean;
  commitCount: number;
  /** The mock user's GitHub permission; null: no access in the default world. */
  access: Access | null;
}

export const MOCK_WORLD = {
  installation: {
    id: 'inst_01JD8Y3A1B2C',
    /** Not in the fixtures (the contract never shows GitHub's installation ID): any fixed number. */
    githubInstallationId: 58_000_001,
    accountLogin: 'team-ragnarok',
  },
  user: {
    id: 'usr_01JD8Y2M4K7Q',
    githubUserId: 1_234_567,
    login: 'shreekumar-b',
    name: 'Shreekumar B',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1234567',
  },
  repos: [
    {
      id: 'repo_01JD8Y6Q3W',
      githubRepoId: 812_345_678,
      fullName: 'team-ragnarok/storefront',
      private: true,
      commitCount: 2_400,
      access: 'admin',
    },
    {
      id: 'repo_01JD8Y7R5X',
      githubRepoId: 812_345_679,
      fullName: 'team-ragnarok/billing-service',
      private: true,
      commitCount: 1_200,
      access: 'read',
    },
    {
      id: 'repo_01JD8Y8S6Y',
      githubRepoId: 812_345_680,
      fullName: 'team-ragnarok/docs-site',
      private: false,
      commitCount: 180,
      access: 'maintain',
    },
    // Only in E05's backfilling and backfill-failed states: the mock user cannot see it by default.
    {
      id: 'repo_01JD8Y9T7Z',
      githubRepoId: 812_345_681,
      fullName: 'team-ragnarok/mobile-app',
      defaultBranch: 'develop',
      private: true,
      commitCount: 3_000,
      access: null,
    },
  ] satisfies MockRepo[],
} as const;

const STOREFRONT = 'repo_01JD8Y6Q3W';
const BILLING = 'repo_01JD8Y7R5X';
const DOCS = 'repo_01JD8Y8S6Y';

/** Backfill and activity as E05 shows them. */
const REPO_STATE: Record<
  string,
  {
    status: 'none' | 'running' | 'done' | 'failed';
    progress: number | null;
    startedAt: string | null;
    completedAt: string | null;
    lastActivityAt: string | null;
    createdAt: string;
  }
> = {
  repo_01JD8Y6Q3W: {
    status: 'done',
    progress: 1,
    startedAt: '2026-11-20T08:00:00Z',
    completedAt: '2026-11-20T08:11:42Z',
    lastActivityAt: '2026-11-29T09:42:10Z',
    createdAt: '2026-11-20T07:59:30Z',
  },
  repo_01JD8Y7R5X: {
    status: 'running',
    progress: 0.42,
    startedAt: '2026-11-29T09:30:00Z',
    completedAt: null,
    lastActivityAt: '2026-11-29T09:31:00Z',
    createdAt: '2026-11-29T09:29:40Z',
  },
  repo_01JD8Y8S6Y: {
    status: 'done',
    progress: 1,
    startedAt: '2026-11-21T10:00:00Z',
    completedAt: '2026-11-21T10:01:37Z',
    lastActivityAt: '2026-11-27T14:05:00Z',
    createdAt: '2026-11-21T09:59:50Z',
  },
  repo_01JD8Y9T7Z: {
    status: 'none',
    progress: null,
    startedAt: null,
    completedAt: null,
    lastActivityAt: null,
    createdAt: '2026-11-29T09:45:00Z',
  },
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A graph for a report whose fixture has none: its items as nodes, no edges. */
export function graphFromReport(r: PredictionReport): GraphResponse {
  const gaps = new Set(r.testGaps.map((g) => g.ref.symbol));
  const n = r.items.length;
  return GraphResponseSchema.parse({
    predictionId: r.id,
    nodes: r.items.map((i) => ({
      id: i.id,
      label: i.ref.symbol.split('#').at(-1) || i.ref.symbol,
      kind: i.kind,
      ref: i.ref,
      depth: i.depth,
      source: i.source,
      isChanged: i.isChanged,
      isPublicSurface: i.isPublicSurface,
      riskContribution: Math.round((1 - (i.rank - 1) / Math.max(n, 1)) * 100) / 100,
      hasTestGap: gaps.has(i.ref.symbol),
    })),
    edges: [],
    totalNodes: n,
    truncated: false,
  });
}

/** The E08 row of a PR number (default state: every state, newest first). */
const prRows = (): PullRequestSummary[] =>
  (mockBody('E08', 'default') as { data: unknown[] }).data.map((p) =>
    PullRequestSummarySchema.parse(p),
  );

function synthetic(
  base: PredictionReport,
  changes: {
    id: string;
    prId: string;
    prNumber: number;
    headSha: string;
    createdAt: string;
    score: number;
    band: PredictionReport['risk']['band'];
    counts?: { itemsTotal: number; testsSelected: number; testGaps: number; unresolved: number };
  },
): PredictionReport {
  const r = structuredClone(base);
  Object.assign(r, {
    id: changes.id,
    prId: changes.prId,
    prNumber: changes.prNumber,
    headSha: changes.headSha,
    createdAt: changes.createdAt,
    inputHash: `sha256:${sha256(changes.id)}`,
    status: 'completed',
    risk: { ...r.risk, score: changes.score, band: changes.band },
  });
  const c = changes.counts;
  if (c) {
    r.itemsTotal = c.itemsTotal;
    r.tests.selectedCount = c.testsSelected;
    r.testGaps = Array.from(
      { length: c.testGaps },
      (_, i) => base.testGaps[i % base.testGaps.length]!,
    );
    const extra = c.unresolved - r.unresolved.count;
    const reason = r.unresolved.samples[0]?.reason ?? 'computed_call';
    r.unresolved = {
      ...r.unresolved,
      count: c.unresolved,
      byReason: { ...r.unresolved.byReason, [reason]: r.unresolved.byReason[reason] + extra },
    };
  }
  return PredictionReportSchema.parse(r);
}

async function seedTenant(tx: TenantTx): Promise<void> {
  const W = MOCK_WORLD;
  await addRepos(
    tx,
    W.repos.map((r) => ({
      id: r.id,
      githubRepoId: r.githubRepoId,
      fullName: r.fullName,
      defaultBranch: ('defaultBranch' in r ? r.defaultBranch : undefined) ?? 'main',
      private: r.private,
    })),
  );
  for (const r of W.repos) {
    const s = REPO_STATE[r.id]!;
    await tx.query(
      `UPDATE repos SET commit_count = $2, backfill_status = $3, backfill_progress = $4, backfill_started_at = $5,
         backfill_completed_at = $6, last_activity_at = $7, created_at = $8 WHERE id = $1`,
      [
        r.id,
        r.commitCount,
        s.status,
        s.progress,
        s.startedAt,
        s.completedAt,
        s.lastActivityAt,
        s.createdAt,
      ],
    );
  }

  // E15: storefront's settings were last saved by the mock user; billing-service's never (updatedBy null).
  await tx.query(
    `UPDATE repos SET settings_updated_at = $2, settings_updated_by = $3 WHERE id = $1`,
    [STOREFRONT, '2026-11-20T08:12:00Z', W.user.login],
  );
  await tx.query(`UPDATE repos SET settings_updated_at = $2 WHERE id = $1`, [
    BILLING,
    '2026-11-29T09:30:00Z',
  ]);
  await tx.query(
    `INSERT INTO repo_usage (repo_id, month, compute_ms) VALUES ($1, '2026-11-01', $2), ($3, '2026-11-01', $4)`,
    [STOREFRONT, 212.4 * 60_000, BILLING, 18.2 * 60_000],
  );

  // E08 pull requests (storefront), plus older merged ones so the default page has a next page.
  const rows = prRows();
  const prs = [
    ...rows.map((p) => ({ repoId: STOREFRONT, ...p })),
    ...[462, 461, 460].map((number, i) => ({
      repoId: STOREFRONT,
      id: `pr_01JD9J${String.fromCharCode(65 + i)}0000`,
      number,
      title: `Earlier change #${number}`,
      url: `https://github.com/team-ragnarok/storefront/pull/${number}`,
      author: { login: 'meera-s', avatarUrl: 'https://avatars.githubusercontent.com/u/5550001' },
      state: 'merged' as const,
      baseRef: 'main',
      headSha: sha256(`head-${number}`).slice(0, 40),
      updatedAt: `2026-11-2${4 - i}T10:00:00Z`,
      mergedAt: `2026-11-2${4 - i}T10:00:00Z`,
      latestAnalysis: null,
    })),
  ];
  // E10's low-history report is a docs-site PR that E08 (storefront) does not list.
  const lowHistory = PredictionReportSchema.parse(mockBody('E10', 'low-history'));
  prs.push({
    repoId: DOCS,
    id: lowHistory.prId,
    number: lowHistory.prNumber,
    title: 'Document the release checklist',
    url: `https://github.com/team-ragnarok/docs-site/pull/${lowHistory.prNumber}`,
    author: { login: 'riya-dev', avatarUrl: 'https://avatars.githubusercontent.com/u/7654321' },
    state: 'open',
    baseRef: 'main',
    headSha: lowHistory.headSha,
    updatedAt: lowHistory.createdAt,
    mergedAt: null,
    latestAnalysis: null,
  });
  for (const p of prs)
    await tx.query(
      `INSERT INTO pull_requests (id, repo_id, number, state, head_sha, merged_at, github_updated_at, title, html_url,
         author_login, author_avatar_url, base_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        p.id,
        p.repoId,
        p.number,
        p.state,
        p.headSha,
        p.mergedAt,
        p.updatedAt,
        p.title,
        p.url,
        p.author.login,
        p.author.avatarUrl,
        p.baseRef,
      ],
    );

  // Reports and graphs.
  const report = (state: string) => PredictionReportSchema.parse(mockBody('E10', state));
  const graph = (state: string) => GraphResponseSchema.parse(mockBody('E11', state));
  const row = (n: number) => rows.find((p) => p.number === n)!;
  const r463 = row(463);
  const a463 = r463.latestAnalysis!;
  const pr482 = row(482);
  const reports: { report: PredictionReport; graph?: GraphResponse }[] = [
    { report: report('high'), graph: graph('small') },
    ...[
      'medium',
      'low',
      'partial',
      'over-budget',
      'with-summary',
      'zero-unresolved',
      'low-history',
    ].map((s) => ({ report: report(s) })),
    {
      report: synthetic(report('high'), {
        id: a463.predictionId!,
        prId: r463.id,
        prNumber: 463,
        headSha: r463.headSha,
        createdAt: a463.completedAt!,
        score: a463.score!,
        band: a463.band!,
        counts: {
          itemsTotal: a463.itemsTotal!,
          testsSelected: a463.testsSelected!,
          testGaps: a463.testGaps!,
          unresolved: a463.unresolved!,
        },
      }),
      graph: graph('large'),
    },
  ];
  const earlier = (
    mockBody('E09', 'default') as {
      predictions: {
        predictionId: string;
        headSha: string;
        score: number;
        band: 'low' | 'medium' | 'high';
        createdAt: string;
      }[];
    }
  ).predictions[1]!;
  reports.push({
    report: synthetic(report('medium'), {
      id: earlier.predictionId,
      prId: pr482.id,
      prNumber: 482,
      headSha: earlier.headSha,
      createdAt: earlier.createdAt,
      score: earlier.score,
      band: earlier.band,
    }),
  });
  for (const { report: r, graph: g } of reports)
    await savePrediction(tx, {
      installationId: W.installation.id,
      report: r,
      graph: g ?? graphFromReport(r),
      timings: { totalMs: Date.parse(r.createdAt) % 60_000 },
    });

  // Analyses as E08 shows them (savePrediction recorded the finished ones; times and the unfinished ones here).
  for (const p of rows) {
    const a = p.latestAnalysis;
    if (!a) continue;
    await tx.query(
      `INSERT INTO analyses (pr_id, head_sha, status, prediction_id, started_at, completed_at, created_at, error)
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, COALESCE($5::timestamptz, $7::timestamptz), $8)
       ON CONFLICT (pr_id, head_sha) DO UPDATE SET status = EXCLUDED.status, started_at = EXCLUDED.started_at,
         completed_at = EXCLUDED.completed_at, created_at = EXCLUDED.created_at`,
      [
        p.id,
        p.headSha,
        a.status,
        a.predictionId,
        a.startedAt,
        a.completedAt,
        p.updatedAt,
        a.status === 'failed' ? 'Analysis failed' : null,
      ],
    );
  }

  // E14's backtest for storefront.
  const bt = BacktestSchema.parse((mockBody('E14', 'default') as { backtest: unknown }).backtest);
  await insertBacktest(tx, STOREFRONT, bt);
}

export async function insertBacktest(
  tx: TenantTx,
  repoId: string,
  bt: ReturnType<typeof BacktestSchema.parse>,
): Promise<void> {
  const hash = /^sha256:[0-9a-f]{64}$/.test(bt.preregistrationHash)
    ? bt.preregistrationHash
    : `sha256:${sha256(bt.preregistrationHash)}`;
  await tx.query(
    `INSERT INTO backtest_runs (id, repo_id, prereg_hash, official, status, label_tiers, pr_count, metrics, baselines,
       report_url, completed_at, created_at)
     VALUES ($1, $2, $3, false, $4, $5, $6, $7, '{}'::jsonb, $8, $9, COALESCE($9, now()))
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, metrics = EXCLUDED.metrics,
       completed_at = EXCLUDED.completed_at`,
    [
      bt.runId,
      repoId,
      hash,
      bt.status,
      bt.labelTiers,
      bt.prCount,
      bt,
      bt.reportUrl,
      bt.completedAt,
    ],
  );
}

/**
 * Seeds the mock world, replacing an earlier seed of it (its installation's tenant and index rows are dropped
 * first). Never run against production data: the CLI refuses NODE_ENV=production.
 */
export async function seedMockWorld(db: DbClient): Promise<void> {
  const W = MOCK_WORLD;
  await db.pool.query('DELETE FROM object_index WHERE installation_id = $1', [W.installation.id]);
  await db.pool.query(`DROP SCHEMA IF EXISTS "${tenantSchemaName(W.installation.id)}" CASCADE`);
  await db.pool.query('DELETE FROM installations WHERE id = $1', [W.installation.id]);
  await upsertUser(db, W.user);
  await registerInstallation(db, { ...W.installation, accountType: 'organization' });
  await withTenant(db, W.installation.id, seedTenant);
}
