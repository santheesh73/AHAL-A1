// Deterministic IDs for GitHub-backed records (ADR 0016). Each ID is a Crockford base32 body, so it matches the
// contract's ID schemas (`<prefix>[0-9A-HJKMNP-TV-Z]{10,26}`), and is derived from GitHub's own numeric IDs: the API
// can name a repo or PR from a webhook payload without a database round trip, and a replayed delivery maps to the
// same rows. Pure and platform-neutral (no node:crypto): the prediction ID takes a hex digest the caller computed.
import { ID_PREFIXES } from './schemas/common.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Fixed-width Crockford base32 of a non-negative integer; throws if it does not fit. */
export function base32(value: bigint, width: number): string {
  if (value < 0n) throw new RangeError('base32: negative value');
  let out = '';
  let v = value;
  for (let i = 0; i < width; i++) {
    out = ALPHABET[Number(v & 31n)] + out;
    v >>= 5n;
  }
  if (v !== 0n) throw new RangeError(`base32: ${value} does not fit in ${width} characters`);
  return out;
}

const githubId = (id: number | bigint, name: string): bigint => {
  const v = BigInt(id);
  if (v <= 0n) throw new RangeError(`${name} must be a positive integer`);
  return v;
};

/** 10 characters hold any ID below 2^50, far above GitHub's numeric IDs. */
const ID_WIDTH = 10;
/** 6 characters hold PR numbers below 2^30. */
const PR_NUMBER_WIDTH = 6;

/** `inst_` + base32(GitHub installation ID). */
export const installationIdOf = (githubInstallationId: number | bigint): string =>
  ID_PREFIXES.installation + base32(githubId(githubInstallationId, 'installation id'), ID_WIDTH);

/** `usr_` + base32(GitHub user ID): a dashboard user's ID on first login (B7). */
export const userIdOf = (githubUserId: number | bigint): string =>
  ID_PREFIXES.user + base32(githubId(githubUserId, 'user id'), ID_WIDTH);

/** `repo_` + base32(GitHub repository ID). Stable across renames and transfers. */
export const repoIdOf = (githubRepoId: number | bigint): string =>
  ID_PREFIXES.repo + base32(githubId(githubRepoId, 'repository id'), ID_WIDTH);

/** `pr_` + base32(repository ID) + base32(PR number): 16 characters. */
export const pullRequestIdOf = (githubRepoId: number | bigint, prNumber: number): string =>
  ID_PREFIXES.pullRequest +
  base32(githubId(githubRepoId, 'repository id'), ID_WIDTH) +
  base32(githubId(prNumber, 'PR number'), PR_NUMBER_WIDTH);

/**
 * `pred_` + base32 of the first 128 bits of `hexDigest`: 26 characters. The caller hashes the PR ID together with the
 * report's `inputHash`, so the same PR analysed on the same inputs gets the same prediction ID (an idempotent insert).
 */
export function predictionIdOf(hexDigest: string): string {
  if (!/^[0-9a-f]{32,}$/.test(hexDigest))
    throw new Error('predictionIdOf: needs ≥ 32 lowercase hex chars');
  return ID_PREFIXES.prediction + base32(BigInt(`0x${hexDigest.slice(0, 32)}`), 26);
}
