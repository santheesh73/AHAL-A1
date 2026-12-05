// The cutoff (hard rule 5): history used for a prediction must predate its base commit.
// Every read takes `asOf` and keeps only commits strictly before it.

export interface AsOf {
  /** The base commit of the prediction. */
  sha: string;
  /** Its committer time, unix seconds. */
  timestamp: number;
}

export interface Sequenced {
  sha: string;
  seq: number;
  committedAt: number;
}

/**
 * Predicate for "strictly before `asOf`": committer time before the cutoff time, and — when the cutoff commit is on
 * the mined first-parent line — an earlier position on that line. Either condition alone can be fooled (clock skew,
 * a base that is not on the line), so both must hold when both are known.
 */
export function before(asOf: AsOf, seqOfCutoff: number | undefined): (c: Sequenced) => boolean {
  return (c) =>
    c.sha !== asOf.sha &&
    c.committedAt < asOf.timestamp &&
    (seqOfCutoff === undefined || c.seq < seqOfCutoff);
}

/** A fact (a bug link) is usable at `asOf` only if it was knowable before the cutoff time. */
export const knownBefore = (asOf: AsOf, knownAt: number): boolean => knownAt < asOf.timestamp;
