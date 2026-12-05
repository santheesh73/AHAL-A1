// Ground-truth labels (kickoff §B5, ADR 0015). Labels may use the future — predictions may not.
//   T2: code files of every later fix whose SZZ link names the PR commit as inducing.
//   T3: code files of reverts / hotfixes naming the PR commit, landing within 14 days.
// A link's own `files` come from blaming the fix, so they are always a subset of the PR's files; the fix's files
// say what actually had to change, which is what a blast radius should have shown.
import type { BugLink, HistoryCommit } from '@ahal/history';

import type { MinedData, ReplayPr } from './sample.js';
import { cmp, DAY, isCodeFile } from './util.js';

export const T3_WINDOW_DAYS = 14;

export interface LabelFix {
  sha: string;
  method: 'szz' | 'revert' | 'hotfix';
  files: string[];
}

export interface PrLabels {
  t2: string[];
  t3: string[];
  /** T2 ∪ T3 (the primary label set). */
  all: string[];
  fixes: LabelFix[];
}

interface Index {
  bySha: Map<string, HistoryCommit>;
  linksByInducing: Map<string, BugLink[]>;
}
const indexCache = new WeakMap<MinedData, Index>();
const indexOf = (mined: MinedData): Index => {
  let ix = indexCache.get(mined);
  if (!ix) {
    const linksByInducing = new Map<string, BugLink[]>();
    for (const l of mined.links) {
      const list = linksByInducing.get(l.inducingSha) ?? [];
      list.push(l);
      linksByInducing.set(l.inducingSha, list);
    }
    ix = { bySha: new Map(mined.commits.map((c) => [c.sha, c])), linksByInducing };
    indexCache.set(mined, ix);
  }
  return ix;
};

const sorted = (s: Iterable<string>) => [...new Set(s)].sort(cmp);

export function labelsFor(
  mined: MinedData,
  pr: Pick<ReplayPr, 'sha' | 'seq' | 'committedAt'>,
): PrLabels {
  const { bySha, linksByInducing } = indexOf(mined);
  const t2 = new Set<string>();
  const t3 = new Set<string>();
  const fixes: LabelFix[] = [];
  for (const link of linksByInducing.get(pr.sha) ?? []) {
    const fix = bySha.get(link.fixSha);
    if (!fix || fix.seq <= pr.seq) continue;
    const files = fix.counted.filter(isCodeFile);
    if (link.method === 'szz') files.forEach((f) => t2.add(f));
    else if (fix.committedAt - pr.committedAt <= T3_WINDOW_DAYS * DAY)
      files.forEach((f) => t3.add(f));
    else continue;
    fixes.push({ sha: fix.sha, method: link.method, files });
  }
  fixes.sort((a, b) => cmp(a.sha, b.sha) || cmp(a.method, b.method));
  return { t2: sorted(t2), t3: sorted(t3), all: sorted([...t2, ...t3]), fixes };
}
