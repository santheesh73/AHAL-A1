// @ahal/outcomes — links predictions to what actually happened (B8): CI failures in the next 10
// commits, reverts, hotfixes and SZZ labels within a 14-day window.
import { NotImplementedError } from '@ahal/errors';

export type OutcomeType = 'ci_fail' | 'revert' | 'hotfix' | 'szz' | 'error';

export interface Outcome {
  predictionId: string;
  type: OutcomeType;
  ref: string;
  files: string[];
  observedAt: string;
}

export interface OutcomeLinker {
  ingestWorkflowRun(input: { repoId: string; workflowRunId: number }): Promise<Outcome[]>;
  trackOutcomes(input: { repoId: string; predictionId: string }): Promise<Outcome[]>;
}

export function createOutcomeLinker(): OutcomeLinker {
  return {
    ingestWorkflowRun: () => Promise.reject(new NotImplementedError('B8', 'ingestWorkflowRun')),
    trackOutcomes: () => Promise.reject(new NotImplementedError('B8', 'trackOutcomes')),
  };
}
