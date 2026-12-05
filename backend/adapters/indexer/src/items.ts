// Adapter-side contract context for ImpactResult → AffectedItem: stable item IDs and GitHub blob URLs.
// Core cannot hash (it stays crypto-free) or know the repository, so this is where they are added.
import { createHash } from 'node:crypto';

import type { ContractContext } from '@ahal/core-impact';

/** Crockford base32, the contract's ID alphabet. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `<prefix>` + 26 Crockford characters of sha256(key): the contract's prefixed-ID shape, stable per key. */
export function prefixedId(prefix: string, key: string): string {
  const digest = createHash('sha256').update(key).digest();
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return `${prefix}${out}`;
}

/** `item_` + 26 Crockford characters derived from sha256(head SHA, symbol ID): same symbol → same ID. */
export const itemIdFor = (headSha: string, symbolId: string): string =>
  prefixedId('item_', `${headSha}\0${symbolId}`);

const encodePath = (file: string) => file.split('/').map(encodeURIComponent).join('/');

export function contractContext(repoFullName: string, headSha: string): ContractContext {
  return {
    itemId: (symbolId) => itemIdFor(headSha, symbolId),
    blobUrl: (file, line) =>
      `https://github.com/${repoFullName}/blob/${headSha}/${encodePath(file)}#L${line}`,
  };
}
