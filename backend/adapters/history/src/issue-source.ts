// What the miner needs from GitHub, as an interface: the implementation lives in @ahal/github (REST), tests use
// fakes, and without a token the miner runs offline (tiers from commit messages only).
import type { IssueFact } from './pure/fixes.js';

export interface IssueSource {
  /**
   * Merged PRs containing `sha` (`GET /repos/{o}/{r}/commits/{sha}/pulls`), earliest merge first; `mergedAt` in unix
   * seconds. Includes backport / release PRs merged later: callers filter by merge time.
   */
  pullsOf(sha: string): Promise<{ number: number; mergedAt: number }[]>;
  /** Issues a PR closes (closing keywords in its body; the body itself is not kept). */
  linkedIssues(pr: number): Promise<number[]>;
  /** Creation time, bug label and when it was applied; null when the number is not an issue. */
  issue(number: number): Promise<IssueFact | null>;
}

/** Memoises a source for one run (every lookup at most once). */
export function memoIssueSource(source: IssueSource): IssueSource & { calls: () => number } {
  const pulls = new Map<string, Promise<{ number: number; mergedAt: number }[]>>();
  const linked = new Map<number, Promise<number[]>>();
  const issues = new Map<number, Promise<IssueFact | null>>();
  let calls = 0;
  const memo = <K, V>(cache: Map<K, Promise<V>>, key: K, load: () => Promise<V>): Promise<V> => {
    let hit = cache.get(key);
    if (!hit) {
      calls += 1;
      hit = load();
      cache.set(key, hit);
    }
    return hit;
  };
  return {
    pullsOf: (sha) => memo(pulls, sha, () => source.pullsOf(sha)),
    linkedIssues: (pr) => memo(linked, pr, () => source.linkedIssues(pr)),
    issue: (n) => memo(issues, n, () => source.issue(n)),
    calls: () => calls,
  };
}
