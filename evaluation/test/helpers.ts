import type { BugLink, HistoryCommit } from '@ahal/history';

import type { MinedData } from '../harness/sample.js';

export const sha = (n: number) => n.toString(16).padStart(40, '0');

export const commit = (
  seq: number,
  counted: string[],
  over: Partial<HistoryCommit> = {},
): HistoryCommit => ({
  sha: sha(seq + 1),
  seq,
  committedAt: 1_700_000_000 + seq * 86_400,
  prNumber: seq,
  counted,
  renames: [],
  ...over,
});

export const link = (
  fix: HistoryCommit,
  inducing: HistoryCommit,
  method: BugLink['method'] = 'szz',
): BugLink => ({
  fixSha: fix.sha,
  inducingSha: inducing.sha,
  method,
  confidence: 'low',
  files: [...inducing.counted],
  knownAt: fix.committedAt,
  issueNumbers: [],
});

export const mined = (commits: HistoryCommit[], links: BugLink[] = []): MinedData => ({
  head: commits.at(-1)!.sha,
  commits,
  links,
});
