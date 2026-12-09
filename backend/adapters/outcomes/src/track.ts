// track-outcomes (B8, ADR 0018): opens a merged PR's 14-day window for its prediction and re-derives the window's
// outcomes from the stored facts; closes it once due and the mined history is complete. Idempotent: running it again
// replaces an open window's outcomes with the same or newer ones; a closed window is final.
import {
  ciRepo,
  lockOutcomeWindow,
  openOutcomeWindow,
  outcomeFacts,
  prOfPrediction,
  saveOutcomes,
  windowCandidate,
  withTenant,
  type DbClient,
  type WindowSkip,
} from '@ahal/db';
import type { ActionsSource } from '@ahal/github';

import { linkOutcomes, needsBranchHead, type PendingReason } from './link.js';

export interface TrackDeps {
  db: DbClient;
  actions: Pick<ActionsSource, 'branchHead'>;
  now?: () => number;
}

export interface TrackInput {
  tenant: string;
  installationId: number;
  predictionId: string;
}

export type TrackResult =
  | { status: 'no_window'; reason: WindowSkip | 'unknown_prediction' | 'unknown_repo' }
  | {
      status: 'open' | 'pending' | 'closed' | 'final';
      /** The window's prediction (the PR's best one; not always the job's). */
      predictionId: string;
      outcomes: number;
      pendingReason?: PendingReason;
      /** GitHub's default-branch head when mined history is behind it: mine up to it. */
      mineUntil?: string;
    };

export async function trackOutcomes(deps: TrackDeps, input: TrackInput): Promise<TrackResult> {
  const now = (deps.now ?? Date.now)();
  type Opened =
    | { reason: WindowSkip | 'unknown_prediction' | 'unknown_repo' }
    | {
        window: Awaited<ReturnType<typeof openOutcomeWindow>>;
        repo: { fullName: string; defaultBranch: string };
        facts: Awaited<ReturnType<typeof outcomeFacts>>;
      };
  const opened = await withTenant(deps.db, input.tenant, async (tx): Promise<Opened> => {
    const prId = await prOfPrediction(tx, input.predictionId);
    if (!prId) return { reason: 'unknown_prediction' as const };
    const c = await windowCandidate(tx, prId);
    if ('skip' in c) return { reason: c.skip };
    const repo = await ciRepo(tx, c.repoId);
    if (!repo) return { reason: 'unknown_repo' as const };
    const window = await openOutcomeWindow(tx, c);
    const facts = window.closedAt ? null : await outcomeFacts(tx, window.predictionId);
    return { window, repo, facts };
  });
  if ('reason' in opened) return { status: 'no_window', reason: opened.reason };
  const { window, repo, facts } = opened;
  if (!facts) return { status: 'final', predictionId: window.predictionId, outcomes: 0 };

  let defaultBranchHead: string | null | undefined;
  if (needsBranchHead(facts, now)) {
    const [owner = '', name = ''] = repo.fullName.split('/');
    defaultBranchHead = await deps.actions.branchHead(
      { installationId: input.installationId, owner, repo: name },
      repo.defaultBranch,
    );
  }

  // Link and save on facts read under the window's row lock: two jobs of one window (merge, sweep, re-run) are
  // serialised, so one that read older facts cannot save over a newer result or close on them.
  return await withTenant(deps.db, input.tenant, async (tx) => {
    if (!(await lockOutcomeWindow(tx, window.predictionId)))
      return { status: 'final' as const, predictionId: window.predictionId, outcomes: 0 };
    const fresh = await outcomeFacts(tx, window.predictionId);
    if (!fresh) return { status: 'final' as const, predictionId: window.predictionId, outcomes: 0 };
    const d = linkOutcomes(fresh, {
      now,
      ...(defaultBranchHead !== undefined ? { defaultBranchHead } : {}),
    });
    const saved = await saveOutcomes(
      tx,
      window.predictionId,
      d.outcomes,
      d.close
        ? { close: true, at: new Date(now).toISOString() }
        : { close: false, pendingReason: d.pendingReason },
    );
    if (!saved) return { status: 'final' as const, predictionId: window.predictionId, outcomes: 0 };
    const base = { predictionId: window.predictionId, outcomes: d.outcomes.length };
    if (d.close) return { status: 'closed' as const, ...base };
    if (!d.pendingReason) return { status: 'open' as const, ...base };
    const behind =
      d.pendingReason === 'history_behind' &&
      typeof defaultBranchHead === 'string' &&
      defaultBranchHead !== fresh.history?.headSha;
    return {
      status: 'pending' as const,
      ...base,
      pendingReason: d.pendingReason,
      ...(behind && defaultBranchHead ? { mineUntil: defaultBranchHead } : {}),
    };
  });
}
