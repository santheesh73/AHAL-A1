// Session secrets at rest (B7, ADR 0017). A session ID is stored only as its SHA-256, so a database leak yields no
// usable cookie. GitHub user tokens are stored encrypted with AES-256-GCM under a key derived from SESSION_SECRET
// (HKDF), so a database leak alone yields no GitHub access either. node:crypto only.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** 32 random bytes, base64url: a session ID or OAuth state. */
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/** The CSRF token: 16 random bytes as 32 hex characters (the contract's `csrfToken`). */
export const randomCsrfToken = (): string => randomBytes(16).toString('hex');

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

/** Constant-time string equality (different lengths compare unequal without an early exit on content). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) {
    timingSafeEqual(x, x);
    return false;
  }
  return timingSafeEqual(x, y);
}

const VERSION = 'v1';

export interface TokenCipher {
  encrypt(plain: string): string;
  /** Throws on a wrong key, a tampered value or an unknown format. */
  decrypt(sealed: string): string;
}

/** AES-256-GCM with a 96-bit random IV; sealed form `v1.<iv>.<tag>.<ciphertext>` (base64url parts). */
export function createTokenCipher(secret: string): TokenCipher {
  const key = Buffer.from(hkdfSync('sha256', secret, 'ahal', 'github-user-token/v1', 32));
  return {
    encrypt(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return [VERSION, iv, cipher.getAuthTag(), ct]
        .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
        .join('.');
    },
    decrypt(sealed) {
      const [v, iv, tag, ct] = sealed.split('.');
      if (v !== VERSION || !iv || !tag || ct === undefined) throw new Error('unknown token format');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
        authTagLength: 16, // a truncated tag is easier to forge
      });
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(ct, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}
