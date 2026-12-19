// E05–E07 and E14–E16: repositories, their overview, accuracy and settings (Contract.md §8, §12, §13).
import {
  RepoSettingsPatchSchema,
  type AccuracyResponse,
  type Backtest,
  type Page,
  type Repo,
  type RepoOverview,
  type RepoSettings,
  type RepoSettingsPatch,
  type Window,
} from '@ahal/contracts';
import {
  applySettingsPatch,
  ciRunAllMinutes,
  latestBacktestForDashboard,
  lockRepo,
  predictionStats,
  repoSettings,
  reposByGithubIds,
  withTenant,
  writeAudit,
  writeRepoSettings,
  type PredictionStat,
  type SettingsRow,
  type TenantTx,
} from '@ahal/db';

import { HttpProblem } from '../../problem.js';
import { authOf, notFound, repoForUser, toRepo, type RepoAccess } from './access.js';
import type { DashboardDeps, LiveHandlers } from './types.js';
import {
  decodeCursor,
  encodeCursor,
  etagOf,
  invalidField,
  isoSeconds,
  monthStart,
  rate,
  weekStart,
  weeksBetween,
  cmp,
} from './util.js';

const DAY_MS = 24 * 3600_000;
const WINDOW_DAYS: Record<Window, number> = { '7d': 7, '30d': 30, '90d': 90 };
/** Below this many shown items a dismissal rate is noise: reported as null (Contract.md E07). */
const MIN_SHOWN_ITEMS = 20;
/** E14 `live` covers the last 12 weeks. */
const LIVE_WEEKS = 12;
/** The enforced-test-selection gate (PRD US-10, kickoff §7 B7). */
export const TEST_SELECTION_RECALL_GATE = 0.95;

// ── Gate ──────────────────────────────────────────────────────────────────

export interface Gate {
  eligible: boolean;
  reason: string | null;
  /** The completed backtest's test-selection recall, if any. */
  recall: number | null;
}

export function gateOf(bt: Backtest | null): Gate {
  if (!bt || bt.status !== 'completed')
    return {
      eligible: false,
      reason: 'No completed backtest yet (runs after backfill completes)',
      recall: null,
    };
  if (!bt.testSelection)
    return {
      eligible: false,
      reason: 'The completed backtest has no test-selection result',
      recall: null,
    };
  const recall = bt.testSelection.recall;
  return recall >= TEST_SELECTION_RECALL_GATE
    ? { eligible: true, reason: null, recall }
    : {
        eligible: false,
        reason: `Test-selection recall ${recall.toFixed(2)} < ${TEST_SELECTION_RECALL_GATE}`,
        recall,
      };
}

// ── Aggregations ──────────────────────────────────────────────────────────

/** UNRESOLVED call sites over all call sites the analyser met (UNRESOLVED + resolved static edges), pooled. */
export const unresolvedRate = (stats: readonly PredictionStat[]) => {
  const unresolved = stats.reduce((n, s) => n + s.unresolved, 0);
  const resolved = stats.reduce((n, s) => n + s.resolvedEdges, 0);
  return rate(unresolved, unresolved + resolved);
};

export const dismissal = (stats: readonly PredictionStat[]) => {
  const shown = stats.reduce((n, s) => n + s.shownItems, 0);
  const dismissed = stats.reduce((n, s) => n + s.dismissedItems, 0);
  return { shown, rate: shown < MIN_SHOWN_ITEMS ? null : rate(dismissed, shown) };
};

/**
 * E07 `ciMinutesSaved` (B8): null until a CI run was ingested. `total` sums the window's per-prediction estimates;
 * `percentVsRunAll` compares it with running every test file (today's median full-suite minutes) for each prediction
 * that has an estimate. Selection is not enforced before B11, so the minutes are an estimate (`enforced: false`).
 */
export function ciMinutesSaved(
  stats: readonly PredictionStat[],
  ci: { ingested: boolean; runAllMinutes: number },
): RepoOverview['ciMinutesSaved'] {
  if (!ci.ingested) return null;
  const estimates = stats.flatMap((s) => (s.estMinutesSaved === null ? [] : [s.estMinutesSaved]));
  const total = estimates.reduce((n, m) => n + m, 0);
  const runAll = ci.runAllMinutes * estimates.length;
  return {
    total: Math.round(total * 10) / 10,
    percentVsRunAll: runAll > 0 ? Math.min(1, Math.round((total / runAll) * 1_000) / 1_000) : 0,
    enforced: false,
  };
}

const byWeek = (stats: readonly PredictionStat[]) => {
  const out = new Map<string, PredictionStat[]>();
  for (const s of stats) {
    const w = weekStart(s.createdAt);
    out.set(w, [...(out.get(w) ?? []), s]);
  }
  return out;
};

// ── Settings ──────────────────────────────────────────────────────────────

function settingsBody(
  repoId: string,
  row: SettingsRow,
  gate: Gate,
  now: Date,
): { body: RepoSettings; etag: string; version: string } {
  const body: RepoSettings = {
    repoId,
    ...row.settings,
    budget: { ...row.settings.budget },
    enforceTestSelectionEligible: gate.eligible,
    usage: {
      computeMinutesThisMonth: Math.round(row.computeMsThisMonth / 6_000) / 10,
      // Charged by the LLM gate (B9); summaries are generated from B10.
      llmTokensThisMonth: row.llmTokensThisMonth,
      periodStart: isoSeconds(monthStart(now)),
    },
    updatedAt: isoSeconds(row.updatedAt),
    updatedBy: row.updatedBy ? { login: row.updatedBy } : null,
  };
  // ETag "<version>.<body>": `version` covers the writable state, which is all E16's If-Match compares (usage and
  // eligibility change on their own and must not fail a PATCH); the body part makes E15 revalidate when they change.
  const version = etagOf({ repoId, settings: row.settings, updatedAt: body.updatedAt }).slice(
    1,
    -1,
  );
  return { body, version, etag: `"${version}.${etagOf(body).slice(1, -1)}"` };
}

/** The settings version an If-Match tag names (its part before the dot), or null. */
const versionOfTag = (tag: string): string | null =>
  /^(?:W\/)?"([\w-]+)\.[\w-]+"$/.exec(tag.trim())?.[1] ?? null;

const monthKey = (now: Date) => monthStart(now).toISOString().slice(0, 10);

async function loadSettings(tx: TenantTx, repoId: string, now: Date) {
  const row = await repoSettings(tx, repoId, monthKey(now));
  if (!row) throw notFound();
  return { row, gate: gateOf(await latestBacktestForDashboard(tx, repoId)) };
}

// ── Handlers ──────────────────────────────────────────────────────────────

/** E05 order: lastActivityAt desc (never-active last), then fullName, then ID. */
function compareRepos(a: Repo, b: Repo): number {
  if (a.lastActivityAt !== b.lastActivityAt) {
    if (a.lastActivityAt === null) return 1;
    if (b.lastActivityAt === null) return -1;
    return a.lastActivityAt < b.lastActivityAt ? 1 : -1;
  }
  // Code-point order (not localeCompare): cursors must compare the same on every node, whatever its ICU data.
  return cmp(a.fullName, b.fullName) || cmp(a.id, b.id);
}

export function repoHandlers(deps: DashboardDeps): LiveHandlers {
  const inTenant = <T>(a: RepoAccess, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(deps.db, a.installationId, fn);

  return {
    E05: async (request) => {
      const ctx = authOf(request);
      const q = request.query as {
        installationId?: string;
        q?: string;
        cursor?: string;
        limit: number;
      };
      const v = await ctx.visibility();
      const all: Repo[] = [];
      for (const inst of v.installations) {
        if (q.installationId && inst.id !== q.installationId) continue;
        const grants = v.repos.filter((r) => r.installationId === inst.id);
        if (grants.length === 0) continue;
        const rows = await withTenant(deps.db, inst.id, (tx) =>
          reposByGithubIds(
            tx,
            grants.map((g) => g.githubRepoId),
          ),
        );
        for (const repo of rows) {
          const canAdmin = grants.find((g) => g.githubRepoId === repo.githubRepoId)!.canAdmin;
          all.push(toRepo({ installationId: inst.id, repo, canAdmin }));
        }
      }
      const needle = q.q?.toLowerCase();
      let list = (needle ? all.filter((r) => r.fullName.toLowerCase().includes(needle)) : all).sort(
        compareRepos,
      );
      if (q.cursor) {
        const c = decodeCursor(q.cursor);
        if (
          !(c.a === null || typeof c.a === 'string') ||
          typeof c.n !== 'string' ||
          typeof c.i !== 'string'
        )
          throw invalidField('cursor', 'Invalid cursor');
        const at = { lastActivityAt: c.a, fullName: c.n, id: c.i } as Repo;
        list = list.filter((r) => compareRepos(r, at) > 0);
      }
      const data = list.slice(0, q.limit);
      const last = data.at(-1);
      const page: Page<Repo> = {
        data,
        nextCursor:
          list.length > q.limit && last
            ? encodeCursor({ a: last.lastActivityAt, n: last.fullName, i: last.id })
            : null,
      };
      return page;
    },

    E06: async (request) => {
      const { repoId } = request.params as { repoId: string };
      return toRepo(await repoForUser(deps, authOf(request), repoId));
    },

    E07: async (request) => {
      const { repoId } = request.params as { repoId: string };
      const { window } = request.query as { window: Window };
      const access = await repoForUser(deps, authOf(request), repoId);
      const now = deps.now();
      const from = new Date(now.getTime() - WINDOW_DAYS[window] * DAY_MS);
      const { stats, bt, ci } = await inTenant(access, async (tx) => ({
        stats: await predictionStats(tx, repoId, { from, to: now }),
        bt: await latestBacktestForDashboard(tx, repoId),
        ci: await ciRunAllMinutes(tx, repoId, now),
      }));
      const byBand = { low: 0, medium: 0, high: 0 };
      for (const s of stats) byBand[s.band] += 1;
      const weeks = byWeek(stats);
      const completed = bt?.status === 'completed' ? bt : null;
      const body: RepoOverview = {
        repoId,
        window,
        generatedAt: isoSeconds(now),
        predictions: { total: stats.length, byBand },
        dismissalRate: dismissal(stats).rate,
        unresolvedRate: unresolvedRate(stats),
        ciMinutesSaved: ciMinutesSaved(stats, ci),
        accuracy: {
          recallAt25: completed?.methods.find((m) => m.method === 'ahal')?.recallAt25 ?? null,
          calibrated: stats.at(-1)?.calibrated ?? false,
          backtestRunId: completed?.runId ?? null,
        },
        riskTrend: weeksBetween(from, now).map((w) => {
          const counts = { low: 0, medium: 0, high: 0 };
          for (const s of weeks.get(w) ?? []) counts[s.band] += 1;
          return { weekStart: w, ...counts };
        }),
      };
      return body;
    },

    E14: async (request) => {
      const { repoId } = request.params as { repoId: string };
      const access = await repoForUser(deps, authOf(request), repoId);
      const now = deps.now();
      const from = new Date(
        Date.parse(`${weekStart(now)}T00:00:00Z`) - (LIVE_WEEKS - 1) * 7 * DAY_MS,
      );
      const { stats, bt } = await inTenant(access, async (tx) => ({
        stats: await predictionStats(tx, repoId, { from, to: now }),
        bt: await latestBacktestForDashboard(tx, repoId),
      }));
      const weeks = [...byWeek(stats)].sort(([a], [b]) => (a < b ? -1 : 1));
      const gate = gateOf(bt);
      const body: AccuracyResponse = {
        repoId,
        backtest: bt,
        live: {
          // Weeks without predictions have no rate and are left out.
          dismissalRateByWeek: weeks.map(([w, s]) => {
            const d = dismissal(s);
            return { weekStart: w, rate: d.rate, shownItems: d.shown };
          }),
          unresolvedRateByWeek: weeks.map(([w, s]) => ({ weekStart: w, rate: unresolvedRate(s) })),
        },
        gates: { enforcedTestSelectionEligible: gate.eligible, reason: gate.reason },
      };
      return body;
    },

    E15: async (request, reply) => {
      const { repoId } = request.params as { repoId: string };
      const access = await repoForUser(deps, authOf(request), repoId);
      const now = deps.now();
      const { row, gate } = await inTenant(access, (tx) => loadSettings(tx, repoId, now));
      const { body, etag } = settingsBody(repoId, row, gate, now);
      reply.header('ETag', etag);
      return body;
    },

    E16: async (request, reply) => {
      const ctx = authOf(request);
      const { repoId } = request.params as { repoId: string };
      const patch = request.body as RepoSettingsPatch;
      const access = await repoForUser(deps, ctx, repoId);
      if (!access.canAdmin)
        throw new HttpProblem(
          'forbidden',
          'Changing settings needs admin or maintain permission on the repository.',
        );
      const now = deps.now();
      const ifMatch = request.headers['if-match'];
      const result = await inTenant(access, async (tx) => {
        await lockRepo(tx, repoId);
        const { row, gate } = await loadSettings(tx, repoId, now);
        const current = settingsBody(repoId, row, gate, now);
        if (
          ifMatch !== undefined &&
          !(
            ifMatch.trim() === '*' ||
            ifMatch.split(',').some((t) => versionOfTag(t) === current.version)
          )
        )
          throw new HttpProblem(
            'precondition_failed',
            'The settings changed since they were read; reload and retry.',
          );
        if (patch.enforceTestSelection === true && !gate.eligible)
          throw new HttpProblem(
            'gate_not_met',
            `Enforced test selection needs a completed backtest with test-selection recall ≥ ${TEST_SELECTION_RECALL_GATE} (current: ${gate.recall === null ? 'none' : gate.recall.toFixed(2)}).`,
          );
        const next = applySettingsPatch(row.settings, patch);
        if (next.llmSummary && next.budget.llmTokensPerMonth === 0)
          throw invalidField(
            'budget.llmTokensPerMonth',
            'llmSummary requires budget.llmTokensPerMonth > 0',
          );
        await writeRepoSettings(tx, repoId, { settings: next, at: now, by: ctx.user.login });
        // Same transaction: a settings change is never kept without its audit entry.
        const fields = Object.keys(RepoSettingsPatchSchema.parse(patch)).sort().join(',');
        await writeAudit(tx, {
          actor: ctx.user.id,
          action: `settings.update:${fields}`,
          target: repoId,
        });
        return settingsBody(
          repoId,
          { ...row, settings: next, updatedAt: now, updatedBy: ctx.user.login },
          gate,
          now,
        );
      });
      reply.header('ETag', result.etag);
      return result.body;
    },
  };
}
