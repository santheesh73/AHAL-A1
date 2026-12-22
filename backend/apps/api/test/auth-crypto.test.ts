import { describe, expect, it } from 'vitest';

import {
  createTokenCipher,
  randomCsrfToken,
  randomToken,
  safeEqual,
  sha256Hex,
} from '../src/auth/crypto.js';

const SECRET = 'x'.repeat(32);

describe('session crypto', () => {
  it('seals GitHub tokens with AES-256-GCM: random IVs, round trip, tamper and key checks', () => {
    const cipher = createTokenCipher(SECRET);
    const a = cipher.encrypt('ghu_secret');
    const b = cipher.encrypt('ghu_secret');
    expect(a).not.toBe(b);
    expect(a).not.toContain('ghu_secret');
    expect(a).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(cipher.decrypt(a)).toBe('ghu_secret');
    const [v, iv, tag, ct] = a.split('.');
    const flipped = `${v}.${iv}.${tag}.${ct!.slice(0, -2)}${ct!.at(-2) === 'A' ? 'B' : 'A'}${ct!.slice(-1)}`;
    expect(() => cipher.decrypt(flipped)).toThrow();
    const shortTag = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => cipher.decrypt(`${v}.${iv}.${shortTag}.${ct}`)).toThrow();
    expect(() => createTokenCipher('y'.repeat(32)).decrypt(a)).toThrow();
    expect(() => cipher.decrypt('v0.a.b.c')).toThrow(/format/);
  });

  it('makes random tokens and compares in constant time', () => {
    expect(randomToken()).toMatch(/^[\w-]{43}$/);
    expect(randomCsrfToken()).toMatch(/^[0-9a-f]{32}$/);
    expect(randomToken()).not.toBe(randomToken());
    expect(sha256Hex('a')).toBe('ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
