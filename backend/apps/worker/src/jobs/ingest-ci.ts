// 'ingest-ci' processor. Real implementation: milestone listed in QUEUE_MILESTONES['ingest-ci'] (@ahal/queues).
import { stubProcessor } from './stub.js';

export const processIngestCi = stubProcessor('ingest-ci');
