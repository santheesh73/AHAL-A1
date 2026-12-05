// Bug links that need no blame (pure): reverts and hotfixes.
import type { MinedCommit } from './commits.js';
import type { FixClass, LinkConfidence } from './fixes.js';

export type LinkMethod = 'szz' | 'revert' | 'hotfix';

export interface BugLink {
  /** The commit that fixed or reverted. */
  fixSha: string;
  /** The (mainline) commit that introduced the problem. */
  inducingSha: string;
  method: LinkMethod;
  confidence: LinkConfidence;
  /** Files the link is about (sorted). */
  files: string[];
  /** Unix seconds: when the link became knowable (never before the fix commit). */
  knownAt: number;
  issueNumbers: number[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const compareLinks = (a: BugLink, b: BugLink) =>
  cmp(a.fixSha, b.fixSha) || cmp(a.inducingSha, b.inducingSha) || cmp(a.method, b.method);

/** A subject without a squash-merge `(#123)` suffix: `Revert "x (#12)" (#15)` names `x`. */
const bareSubject = (subject: string) => subject.replace(/\s*\(#\d+\)\s*$/, '');

/**
 * Reverts: `This reverts commit <sha>` (resolved against known commits by unique prefix) or, failing that, a
 * `Revert "<subject>"` title (squash suffixes ignored) matched to the most recent earlier commit with that subject
 * (only within one run). Reverting a revert re-lands a change: the first revert is not bug-inducing, so no link.
 */
export function revertLinks(
  commits: readonly MinedCommit[],
  owners: ReadonlyMap<string, string>,
  subjects: ReadonlyMap<string, string> = new Map(),
): BugLink[] {
  const shas = commits.map((c) => c.sha);
  const resolve = (prefix: string): string | null => {
    const matches = [...owners.keys(), ...shas].filter((s) => s.startsWith(prefix));
    const unique = [...new Set(matches)];
    return unique.length === 1 ? unique[0]! : null;
  };
  const bySubject = new Map<string, MinedCommit>();
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const links: BugLink[] = [];
  for (const c of commits) {
    if (c.flags.isRevert) {
      let target: string | null = null;
      let confidence: LinkConfidence = 'high';
      if (c.flags.revertsSha) target = resolve(c.flags.revertsSha);
      if (!target) {
        const m = /^Revert "(.*)"$/.exec(bareSubject(subjects.get(c.sha) ?? ''));
        const hit = m ? bySubject.get(bareSubject(m[1]!)) : undefined;
        if (hit) {
          target = hit.sha;
          confidence = 'medium';
        }
      }
      const inducing = target ? (owners.get(target) ?? target) : null;
      const reLand = inducing !== null && bySha.get(inducing)?.flags.isRevert === true;
      if (inducing && inducing !== c.sha && !reLand)
        links.push({
          fixSha: c.sha,
          inducingSha: inducing,
          method: 'revert',
          confidence,
          files: [...c.counted],
          knownAt: c.committedAt,
          issueNumbers: [],
        });
    }
    const subject = subjects.get(c.sha);
    if (subject !== undefined) bySubject.set(bareSubject(subject), c);
  }
  return links.sort(compareLinks);
}

export interface HotfixConfig {
  /** A fix within this many days of a merged PR that touched the same files is a hotfix of that PR. */
  windowDays: number;
}

export const DEFAULT_HOTFIX_CONFIG: HotfixConfig = { windowDays: 14 };

/**
 * Hotfixes: a fix-pattern commit touching files changed by a PR merged in the previous `windowDays`. `fixes`
 * classifies commits (any tier counts as a fix pattern).
 */
/** What hotfix detection needs from a commit (mined now, or read back from the store). */
export interface LinkCommit {
  sha: string;
  seq: number;
  committedAt: number;
  counted: readonly string[];
  prNumber: number | null;
  isRevert: boolean;
}

export const linkCommit = (c: MinedCommit): LinkCommit => ({
  sha: c.sha,
  seq: c.seq,
  committedAt: c.committedAt,
  counted: c.counted,
  prNumber: c.flags.prNumber,
  isRevert: c.flags.isRevert,
});

export function hotfixLinks(
  commits: readonly LinkCommit[],
  fixes: ReadonlyMap<string, FixClass>,
  config: HotfixConfig = DEFAULT_HOTFIX_CONFIG,
): BugLink[] {
  const ordered = [...commits].sort((a, b) => a.seq - b.seq);
  const links: BugLink[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const fix = ordered[i]!;
    const cls = fixes.get(fix.sha);
    if (!cls || fix.counted.length === 0) continue;
    // Each touched file is attributed to the most recent PR that changed it inside the window (not to every PR):
    // one fix → at most one PR per file.
    const pending = new Set(fix.counted);
    const byPr = new Map<LinkCommit, string[]>();
    const since = fix.committedAt - config.windowDays * 86_400;
    for (let j = i - 1; j >= 0 && pending.size > 0; j--) {
      const pr = ordered[j]!;
      if (pr.committedAt < since) break;
      if (pr.prNumber === null || pr.counted.length === 0 || pr.isRevert) continue;
      const shared = pr.counted.filter((f) => pending.has(f));
      if (shared.length === 0) continue;
      for (const f of shared) pending.delete(f);
      byPr.set(pr, shared);
    }
    for (const [pr, shared] of byPr)
      links.push({
        fixSha: fix.sha,
        inducingSha: pr.sha,
        method: 'hotfix',
        confidence: cls.confidence === 'high' ? 'medium' : 'low',
        files: [...shared].sort(),
        knownAt: Math.max(fix.committedAt, cls.labelKnownAt ?? fix.committedAt),
        issueNumbers: cls.issues,
      });
  }
  return links.sort(compareLinks);
}
