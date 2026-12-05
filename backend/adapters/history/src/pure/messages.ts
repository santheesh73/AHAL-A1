// Flags derived from a commit message (pure). The message itself is never stored.

const REVERT_BODY = /This reverts commit ([0-9a-f]{7,40})/;
const REVERT_SUBJECT = /^Revert "/;
/** `fix(scope): …`, `fix: …` (Conventional Commits) and fix / bug / hotfix keywords. */
const FIX_KEYWORDS =
  /^(?:fix|hotfix|bugfix)(?:\([^)]*\))?!?:|\b(?:fix(?:es|ed|ing)?|bug(?:fix)?s?|hotfix(?:es)?|regression|crash(?:es|ed)?|broken)\b/i;
/**
 * `fixes #12`, `resolved #12` (GitHub closing keywords). Qualified references (`closes org/repo#12`) are skipped: the
 * message does not say which repository it lives in, and another repository's #12 is not this one's.
 */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi;
/** `fix #12` / `fixes #12` / `fixed #12`: the reference the kickoff's tier (b) relies on. */
const FIX_REF = /\bfix(?:es|ed)?\s+#(\d+)\b/gi;
/** Squash-merge `(#123)` at the end of the subject, or `Merge pull request #123`. */
const SQUASH_PR = /\(#(\d+)\)\s*$/;
const MERGE_PR = /^Merge pull request #(\d+)\b/;

export const subjectOf = (message: string): string => message.split('\n', 1)[0]!.trim();

export interface MessageFlags {
  /** PR number from the subject, when the merge style records it. */
  prNumber: number | null;
  /** Abbreviated or full SHA this commit reverts; `isRevert` without a SHA when only the title says so. */
  isRevert: boolean;
  revertsSha: string | null;
  /** Issue numbers named by a closing keyword. */
  closingIssues: number[];
  /** Issue numbers named by `fix(es|ed)? #n`. */
  fixRefs: number[];
  /** A fix keyword in the subject (heuristic, low confidence on its own). */
  fixKeyword: boolean;
}

const numbers = (re: RegExp, text: string): number[] =>
  [...new Set([...text.matchAll(re)].map((m) => Number(m[1])))].sort((a, b) => a - b);

export function messageFlags(message: string): MessageFlags {
  const subject = subjectOf(message);
  const pr = SQUASH_PR.exec(subject) ?? MERGE_PR.exec(subject);
  const revert = REVERT_BODY.exec(message);
  return {
    prNumber: pr ? Number(pr[1]) : null,
    isRevert: revert !== null || REVERT_SUBJECT.test(subject),
    revertsSha: revert ? revert[1]! : null,
    closingIssues: numbers(CLOSING, message),
    fixRefs: numbers(FIX_REF, message),
    fixKeyword: !REVERT_SUBJECT.test(subject) && FIX_KEYWORDS.test(subject),
  };
}
