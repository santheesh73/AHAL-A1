// Cross-fixture coherence: the mocks describe one world the web app can click through.
import { describe, expect, it } from 'vitest';

import { listMockFiles, loadMock } from './helpers.js';

import type {
  AccuracyResponse,
  GraphResponse,
  MeResponse,
  Page,
  PredictionReport,
  PullRequestDetail,
  PullRequestSummary,
  Repo,
  RepoOverview,
  RepoSettings,
} from '../src/index.js';

const bandFor = (score: number) => (score < 30 ? 'low' : score <= 65 ? 'medium' : 'high');
const reports = listMockFiles()
  .filter((f) => f.endpointId === 'E10')
  .map((f) => ({ state: f.state, report: loadMock<PredictionReport>('E10', f.state).body }));
const repos = loadMock<Page<Repo>>('E05', 'default').body.data;
const prs = loadMock<Page<PullRequestSummary>>('E08', 'default').body.data;

describe('mock world', () => {
  it('has at least 3 repos and 12 PRs spanning every AnalysisStatus and band', () => {
    expect(repos.length).toBeGreaterThanOrEqual(3);
    expect(prs.length).toBeGreaterThanOrEqual(12);
    const statuses = new Set(prs.map((p) => p.latestAnalysis?.status).filter(Boolean));
    expect([...statuses].sort()).toEqual([
      'completed',
      'failed',
      'over_budget',
      'partial',
      'queued',
      'running',
    ]);
    expect(new Set(prs.map((p) => p.latestAnalysis?.band).filter(Boolean))).toEqual(
      new Set(['low', 'medium', 'high']),
    );
  });

  it('uses the Contract.md example IDs', () => {
    const me = loadMock<MeResponse>('E04', 'default').body;
    expect(me.user.id).toBe('usr_01JD8Y2M4K7Q');
    expect(repos[0]!.id).toBe('repo_01JD8Y6Q3W');
    expect(prs[0]).toMatchObject({ id: 'pr_01JDA1K2M3', number: 482 });
    expect(prs[0]!.latestAnalysis!.predictionId).toBe('pred_01JDA1P9Q8');
    expect(loadMock<RepoOverview>('E07', 'default').body.accuracy.backtestRunId).toBe(
      'bt_01JD9A0F7H',
    );
    expect(loadMock<AccuracyResponse>('E14', 'default').body.backtest!.runId).toBe('bt_01JD9A0F7H');
  });

  it('repo list is sorted by lastActivityAt desc and repos belong to the installation', () => {
    const me = loadMock<MeResponse>('E04', 'default').body;
    const times = repos.map((r) => r.lastActivityAt ?? '');
    expect([...times].sort().reverse()).toEqual(times);
    for (const r of repos) expect(r.installationId).toBe(me.installations[0]!.id);
    expect(me.installations[0]!.repoCount).toBe(repos.length);
  });

  it('PR list is sorted by updatedAt desc', () => {
    const times = prs.map((p) => p.updatedAt);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('every E10 report is linked from a PR summary with matching numbers', () => {
    const docsPrReport = reports.find((r) => r.state === 'low-history')!;
    for (const { state, report } of reports) {
      if (state === 'low-history') continue;
      const pr = prs.find((p) => p.latestAnalysis?.predictionId === report.id);
      expect(pr, `no PR links to ${report.id} (${state})`).toBeDefined();
      expect(pr!.id).toBe(report.prId);
      expect(pr!.number).toBe(report.prNumber);
      expect(pr!.headSha).toBe(report.headSha);
      expect(pr!.latestAnalysis).toMatchObject({
        status: report.status,
        score: report.risk.score,
        band: report.risk.band,
        itemsTotal: report.itemsTotal,
        testsSelected: report.tests.selectedCount,
        testGaps: report.testGaps.length,
        unresolved: report.unresolved.count,
        completedAt: report.createdAt,
      });
    }
    expect(docsPrReport.report.repoId).toBe(repos.find((r) => r.tier === 'low_history')!.id);
  });

  it('reports follow the rendering rules: terms sum to the score, bands match defaults, links pin the head SHA', () => {
    for (const { state, report } of reports) {
      const sum = report.risk.terms.reduce((a, t) => a + t.contribution, 0);
      expect(sum, state).toBe(report.risk.score);
      expect(report.risk.band, state).toBe(bandFor(report.risk.score));
      const short = report.headSha.slice(0, 8);
      for (const item of report.items) expect(item.ref.url).toContain(`/blob/${short}/`);
    }
    expect(reports.find((r) => r.state === 'with-summary')!.report.summary).not.toBeNull();
    expect(reports.find((r) => r.state === 'zero-unresolved')!.report.unresolved.count).toBe(0);
    expect(reports.find((r) => r.state === 'low')!.report.commentUrl).toBeNull();
  });

  it('PR detail history is for PR #482, newest first, led by its latest prediction', () => {
    const d = loadMock<PullRequestDetail>('E09', 'default').body;
    expect(d.pullRequest).toEqual(prs[0]);
    expect(d.predictions[0]!.predictionId).toBe(d.pullRequest.latestAnalysis!.predictionId);
  });

  it('E11 small graph contains the E10 high report items as nodes', () => {
    const graph = loadMock<GraphResponse>('E11', 'small').body;
    const high = reports.find((r) => r.state === 'high')!.report;
    expect(graph.predictionId).toBe(high.id);
    const nodeIds = new Set(graph.nodes.map((n) => n.id));
    for (const item of high.items) expect(nodeIds.has(item.id)).toBe(true);
    expect(graph.nodes.length).toBeGreaterThanOrEqual(35);
    expect(graph.nodes.length).toBeLessThanOrEqual(45);
  });

  it('E11 large has 500 nodes and truncated drops the lowest-ranked', () => {
    const large = loadMock<GraphResponse>('E11', 'large').body;
    const truncated = loadMock<GraphResponse>('E11', 'truncated').body;
    expect(large.nodes).toHaveLength(500);
    expect(large.truncated).toBe(false);
    expect(truncated.truncated).toBe(true);
    expect(truncated.totalNodes).toBe(500);
    const minKept = Math.min(
      ...truncated.nodes.filter((n) => !n.isChanged).map((n) => n.riskContribution),
    );
    const kept = new Set(truncated.nodes.map((n) => n.id));
    const maxDropped = Math.max(
      ...large.nodes.filter((n) => !kept.has(n.id)).map((n) => n.riskContribution),
    );
    expect(minKept).toBeGreaterThanOrEqual(maxDropped);
  });

  it('settings belong to known repos and the non-admin state is for a repo without canAdmin', () => {
    const def = loadMock<RepoSettings>('E15', 'default').body;
    const nonAdmin = loadMock<RepoSettings>('E15', 'non-admin').body;
    expect(repos.find((r) => r.id === def.repoId)!.permissions.canAdmin).toBe(true);
    expect(repos.find((r) => r.id === nonAdmin.repoId)!.permissions.canAdmin).toBe(false);
  });

  it('overview default trend sums to the band counts', () => {
    const o = loadMock<RepoOverview>('E07', 'default').body;
    for (const band of ['low', 'medium', 'high'] as const) {
      expect(o.riskTrend.reduce((a, w) => a + w[band], 0)).toBe(o.predictions.byBand[band]);
    }
  });
});
