import { generateKeyPairSync } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createOidcVerifier, OidcError } from '../src/auth/oidc.js';
import {
  actionsClaims,
  startFakeOidcIssuer,
  type FakeOidcIssuer,
} from '../src/testing/fake-oidc.js';

const SHA = 'a'.repeat(40);
const claims = actionsClaims({
  repositoryId: 42,
  repository: 'team/app',
  ref: 'refs/heads/main',
  sha: SHA,
  runId: 9,
});

describe('GitHub Actions OIDC verifier', () => {
  let t = 1_800_000_000_000;
  const now = () => t;
  let fake: FakeOidcIssuer;
  beforeAll(async () => {
    fake = await startFakeOidcIssuer({ now });
  });
  afterAll(() => fake.close());
  const verifier = () => createOidcVerifier({ issuer: fake.issuer, audience: 'ahal', now });

  it('accepts a valid token and reads its claims', async () => {
    await expect(verifier().verify(fake.sign(claims))).resolves.toEqual({
      repositoryId: 42,
      repository: 'team/app',
      ref: 'refs/heads/main',
      sha: SHA,
      eventName: 'push',
      runId: 9,
    });
  });

  it.each([
    ['wrong audience', { aud: 'other' }, /audience/],
    ['wrong issuer', { iss: 'https://evil.example' }, /issuer/],
    ['expired', { exp: 1_800_000_000 - 120 }, /expired/],
    ['not yet valid', { nbf: 1_800_000_000 + 120 }, /not yet valid/],
    ['no repository_id', { repository_id: undefined }, /repository_id/],
    ['bad sha', { sha: 'HEAD' }, /sha/],
  ])('rejects a token with %s', async (_name, over, message) => {
    await expect(verifier().verify(fake.sign({ ...claims, ...over }))).rejects.toThrow(message);
  });

  it('accepts an audience list and 60 s of clock skew', async () => {
    const token = fake.sign({ ...claims, aud: ['x', 'ahal'], exp: 1_800_000_000 - 30 });
    await expect(verifier().verify(token)).resolves.toMatchObject({ repositoryId: 42 });
  });

  it('rejects a foreign key, a tampered payload, alg none and garbage', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const v = verifier();
    await expect(v.verify(fake.sign(claims, { key: other }))).rejects.toThrow(/signature/);
    const [h, , s] = fake.sign(claims).split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, repository_id: '43' })).toString(
      'base64url',
    );
    await expect(v.verify(`${h}.${forged}.${s}`)).rejects.toThrow(/signature/);
    const none = Buffer.from(JSON.stringify({ alg: 'none', kid: 'fake-key-1' })).toString(
      'base64url',
    );
    await expect(v.verify(`${none}.${forged}.`)).rejects.toThrow(/alg/);
    await expect(v.verify('not-a-jwt')).rejects.toBeInstanceOf(OidcError);
    await expect(v.verify('a.b.c')).rejects.toBeInstanceOf(OidcError);
  });

  it('caches the JWKS and refetches an unknown kid at most once a minute', async () => {
    const v = verifier();
    const before = fake.jwksRequests();
    await v.verify(fake.sign(claims));
    await v.verify(fake.sign(claims));
    expect(fake.jwksRequests() - before).toBe(1);
    t += 61_000;
    await expect(v.verify(fake.sign(claims, { kid: 'nope' }))).rejects.toThrow(
      /unknown signing key/,
    );
    await expect(v.verify(fake.sign(claims, { kid: 'nope' }))).rejects.toThrow(
      /unknown signing key/,
    );
    expect(fake.jwksRequests() - before).toBe(2);
    t += 3_600_001;
    await v.verify(fake.sign(claims));
    expect(fake.jwksRequests() - before).toBe(3);
  });

  it('reports unavailable keys when the issuer cannot be reached and nothing is cached', async () => {
    const v = createOidcVerifier({
      issuer: 'http://127.0.0.1:9',
      audience: 'ahal',
      now,
      fetch: () => Promise.reject(new Error('down')),
    });
    await expect(v.verify(fake.sign(claims))).rejects.toThrow(/signing keys unavailable/);
  });

  it('fetches at most once a minute while the issuer is down', async () => {
    let calls = 0;
    const v = createOidcVerifier({
      issuer: 'http://127.0.0.1:9',
      audience: 'ahal',
      now,
      fetch: () => {
        calls++;
        return Promise.reject(new Error('down'));
      },
    });
    for (let i = 0; i < 5; i++)
      await expect(v.verify(fake.sign(claims))).rejects.toThrow(/signing keys unavailable/);
    expect(calls).toBe(1);
    t += 61_000;
    await expect(v.verify(fake.sign(claims))).rejects.toThrow(/signing keys unavailable/);
    expect(calls).toBe(2);
  });

  it('skips a malformed key instead of rejecting the whole key set', async () => {
    const real = await (await fetch(`${fake.issuer}/.well-known/jwks`)).json();
    const v = createOidcVerifier({
      issuer: fake.issuer,
      audience: 'ahal',
      now,
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              keys: [
                { kty: 'RSA', kid: 'broken' },
                ...(real as { keys: unknown[] }).keys,
              ],
            }),
          ),
        ),
    });
    await expect(v.verify(fake.sign(claims))).resolves.toMatchObject({ repositoryId: 42 });
  });
});
