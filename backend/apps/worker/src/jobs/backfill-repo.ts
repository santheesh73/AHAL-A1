// 'backfill-repo' processor. The clone part is B6 (QUEUE_MILESTONES); the history part is B3 (./history.ts) and runs
// once a checkout provider is configured.
import { stubProcessor } from './stub.js';

export { backfillHistoryProcessor } from './history.js';
/** Used while no checkout provider is configured. */
export const processBackfillRepo = stubProcessor('backfill-repo');
