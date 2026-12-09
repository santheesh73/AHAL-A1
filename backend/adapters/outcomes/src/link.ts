// Outcome linking rules (B8, ADR 0018) — pure: the same facts give the same outcomes and decision.
//
// - ci_fail / pr_head: runs on the predicted head (not default-branch runs) whose stored (latest) attempt concluded
//   failure or timed_out. A re-run that passed replaces the failed attempt, so it is no outcome.
// - ci_fail / post_merge: default-branch runs on the merge commit or one of the next 10 default-branch commits that
//   failed, with the commit's position. Observed, not claimed caused: calibration (B10) decides their weight.
// - revert / hotfix / szz: B3 bug links inducing in the PR's commits, known within [merged_at, closes_at); one outcome
//   per fix commit and method. Nothing beyond B3's attribution is guessed (hard rule 2).
//
// A window closes only CI_SETTLE_MS after closes_at (CI of the last commits in the window has time to complete and be
// ingested) and only when the mined history is complete for it: a mined commit at or after closes_at, or the mined head
// is GitHub's current default-branch head (nothing was pushed since).
import type { OutcomeFacts, OutcomeRecord, RunFact } from '@ahal/db';

export const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(['failure', 'timed_out']);

/** Time after closes_at for CI on the window's last commits to finish and be ingested before the window closes. */
export const CI_SETTLE_MS = 6 * 3_600_000;

export type PendingReason = 'history_missing' | 'history_behind';

export interface LinkDecision {
  outcomes: OutcomeRecord[];
  /** Close the window now (outcomes are final). */
  close: boolean;
  /** Why a window past closes_at stays open; null while the window is running or when it closes. */
  pendingReason: PendingReason | null;
}

const runDetail = (r: RunFact) => ({
  workflow: r.workflowName,
  attempt: r.attempt,
  conclusion: r.conclusion,
  failedJobs: r.failedJobs,
});

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 } as const;

export function linkOutcomes(
  facts: OutcomeFacts,
  input: {
    /** Epoch ms. */
    now: number;
    /** GitHub's current default-branch head, when asked (undefined: not asked). */
    defaultBranchHead?: string | null;
  },
): LinkDecision {
  const { window } = facts;
  const outcomes: OutcomeRecord[] = [];

  for (const r of facts.headRuns)
    if (!r.onDefaultBranch && r.conclusion !== null && FAILED_CONCLUSIONS.has(r.conclusion))
      outcomes.push({
        type: 'ci_fail',
        phase: 'pr_head',
        ref: String(r.id),
        files: [],
        observedAt: r.completedAt ?? window.mergedAt,
        detail: { ...runDetail(r), sha: r.headSha },
      });

  const position = new Map(facts.postMergeCommits.map((c) => [c.sha, c.position]));
  for (const r of facts.postMergeRuns) {
    const pos = position.get(r.headSha);
    if (pos === undefined || !r.onDefaultBranch) continue;
    if (r.conclusion === null || !FAILED_CONCLUSIONS.has(r.conclusion)) continue;
    outcomes.push({
      type: 'ci_fail',
      phase: 'post_merge',
      ref: String(r.id),
      files: [],
      observedAt: r.completedAt ?? window.mergedAt,
      detail: { ...runDetail(r), sha: r.headSha, position: pos },
    });
  }

  const fixes = new Map<
    string,
    {
      method: string;
      fixSha: string;
      files: Set<string>;
      inducing: Set<string>;
      knownAt: string;
      confidence: 'low' | 'medium' | 'high';
    }
  >();
  for (const l of facts.bugLinks) {
    const key = `${l.method}\0${l.fixSha}`;
    const f = fixes.get(key) ?? {
      method: l.method,
      fixSha: l.fixSha,
      files: new Set<string>(),
      inducing: new Set<string>(),
      knownAt: l.knownAt,
      confidence: l.confidence,
    };
    for (const file of l.files) f.files.add(file);
    f.inducing.add(l.inducingSha);
    if (l.knownAt < f.knownAt) f.knownAt = l.knownAt;
    if (CONFIDENCE_RANK[l.confidence] > CONFIDENCE_RANK[f.confidence]) f.confidence = l.confidence;
    fixes.set(key, f);
  }
  for (const f of fixes.values())
    outcomes.push({
      type: f.method as 'revert' | 'hotfix' | 'szz',
      phase: 'post_merge',
      ref: f.fixSha,
      files: [...f.files].sort(cmp),
      observedAt: f.knownAt,
      detail: { confidence: f.confidence, inducing: [...f.inducing].sort(cmp) },
    });

  outcomes.sort((a, b) => cmp(a.type, b.type) || cmp(a.phase, b.phase) || cmp(a.ref, b.ref));

  if (input.now < Date.parse(window.closesAt) + CI_SETTLE_MS)
    return { outcomes, close: false, pendingReason: null };
  const h = facts.history;
  if (!h) return { outcomes, close: false, pendingReason: 'history_missing' };
  const covered =
    (h.headCommittedAt !== null && h.headCommittedAt >= window.closesAt) ||
    (input.defaultBranchHead !== undefined &&
      input.defaultBranchHead !== null &&
      input.defaultBranchHead === h.headSha);
  return covered
    ? { outcomes, close: true, pendingReason: null }
    : { outcomes, close: false, pendingReason: 'history_behind' };
}

/** Whether closing needs GitHub's default-branch head (the window is due and mined history alone does not cover it). */
export const needsBranchHead = (facts: OutcomeFacts, now: number): boolean =>
  now >= Date.parse(facts.window.closesAt) + CI_SETTLE_MS &&
  facts.history !== null &&
  !(
    facts.history.headCommittedAt !== null && facts.history.headCommittedAt >= facts.window.closesAt
  );
