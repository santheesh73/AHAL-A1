// 'mine-history' processor (B3): incremental history mining. Needs a checkout provider (see ./history.ts).
import { stubProcessor } from './stub.js';

export { mineHistoryProcessor } from './history.js';
/** Used while no checkout provider is configured. */
export const processMineHistory = stubProcessor('mine-history');
