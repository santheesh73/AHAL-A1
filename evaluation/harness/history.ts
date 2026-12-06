// History as of a PR's base (hard rule 5). The reader moved to @ahal/history in B6 (ADR 0015 amendment) so the CLI,
// this harness and the GitHub App worker share one leakage-tested implementation; re-exported here for the harness's
// existing callers.
export {
  BASELINE_COCHANGE,
  historyAtBase,
  historyInputOf,
  partnerPairs,
  type HistoryAtBase,
} from '@ahal/history';
