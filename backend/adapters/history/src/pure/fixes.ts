// Bug-fix identification (pure), in decreasing confidence:
//   linked_issue      — an issue linked to the fix's PR (GitHub closing reference) carries a bug label
//   referenced_issue  — the message says `fix(es|ed)? #n` / closes #n and issue n carries a bug label
//   keyword           — fix keywords only (`fix:`, "fixes", "bug", …): low confidence
import type { MessageFlags } from './messages.js';

export type FixTier = 'linked_issue' | 'referenced_issue' | 'keyword';
export type LinkConfidence = 'high' | 'medium' | 'low';

export const TIER_CONFIDENCE: Record<FixTier, LinkConfidence> = {
  linked_issue: 'high',
  referenced_issue: 'medium',
  keyword: 'low',
};

/** What GitHub says about an issue, reduced to what mining needs (no titles or bodies). */
export interface IssueFact {
  number: number;
  /** Unix seconds. */
  createdAt: number;
  isBug: boolean;
  /** When a bug label was (last) applied, unix seconds; null when unknown or never. */
  bugLabeledAt: number | null;
}

/**
 * Bug labels: the whole label is the word, optionally behind a namespace (`bug`, `type: bug`, `kind/bug`, `T-bug`,
 * `🐛 bug`, `Bugs`). Labels that merely contain it (`not a bug`, `bug-bounty`, `needs-bug-repro`) do not count.
 */
export const DEFAULT_BUG_LABEL =
  /^(?:[\w.-]+\s*[:/]\s*|[\w]-|\p{Extended_Pictographic}\s*)?(?:bug|defect|regression|crash)s?(?:\s*\p{Extended_Pictographic})?$/iu;

export interface FixClass {
  tier: FixTier;
  confidence: LinkConfidence;
  /** Bug issues behind tiers linked_issue / referenced_issue. */
  issues: number[];
  /** Earliest creation time of those issues (SZZ drops candidates newer than this); null when unknown. */
  issueCreatedAt: number | null;
  /**
   * When the classification became knowable: the latest bug-label time of the issues it relies on (a label added
   * later must not make an older fix visible at an earlier cutoff). Null for keyword fixes (known at commit time).
   */
  labelKnownAt: number | null;
}

export function classifyFix(
  flags: MessageFlags,
  linkedIssues: readonly number[],
  issues: ReadonlyMap<number, IssueFact>,
): FixClass | null {
  if (flags.isRevert) return null; // reverts are links of their own
  const bugs = (ns: readonly number[]) =>
    [...new Set(ns)].map((n) => issues.get(n)).filter((f): f is IssueFact => f?.isBug === true);
  const linked = bugs(linkedIssues);
  const referenced = bugs([...flags.fixRefs, ...flags.closingIssues]);
  const pick = (tier: FixTier, facts: IssueFact[]): FixClass => ({
    tier,
    confidence: TIER_CONFIDENCE[tier],
    issues: facts.map((f) => f.number).sort((a, b) => a - b),
    issueCreatedAt: Math.min(...facts.map((f) => f.createdAt)),
    labelKnownAt: Math.max(...facts.map((f) => f.bugLabeledAt ?? f.createdAt)),
  });
  if (linked.length > 0) return pick('linked_issue', linked);
  if (referenced.length > 0) return pick('referenced_issue', referenced);
  if (flags.fixKeyword)
    return {
      tier: 'keyword',
      confidence: 'low',
      issues: [],
      issueCreatedAt: null,
      labelKnownAt: null,
    };
  return null;
}
