// Pre-registration gate (kickoff §B5): an official run needs `preregistration.md` marked FROZEN and its sha256
// recorded in `preregistration.sha256`; anything else is exploratory and labelled as such everywhere.
import { createHash } from 'node:crypto';

export const sha256 = (text: string): string =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

export interface PreregistrationStatus {
  hash: string;
  frozen: boolean;
  /** The recorded hash, when a lock file exists. */
  recorded: string | null;
  /** Frozen, recorded and unchanged since: an official run may proceed. */
  officialAllowed: boolean;
  reason: string | null;
}

const FROZEN = /^>\s*\*\*Status:\s*FROZEN\b/m;

export function preregistrationStatus(text: string, lock: string | null): PreregistrationStatus {
  const hash = sha256(text);
  const frozen = FROZEN.test(text);
  const recorded = lock?.trim() ? lock.trim() : null;
  const reason = !frozen
    ? 'preregistration.md is not marked FROZEN'
    : recorded === null
      ? 'preregistration.sha256 is missing: record the frozen hash first'
      : recorded !== hash
        ? `preregistration.md changed after freezing (recorded ${recorded}, now ${hash})`
        : null;
  return { hash, frozen, recorded, officialAllowed: reason === null, reason };
}

export class OfficialRunRefused extends Error {
  constructor(reason: string) {
    super(`official run refused: ${reason}. Run without --official for an exploratory run.`);
    this.name = 'OfficialRunRefused';
  }
}

export function assertOfficialAllowed(status: PreregistrationStatus): void {
  if (!status.officialAllowed) throw new OfficialRunRefused(status.reason ?? 'unknown');
}
