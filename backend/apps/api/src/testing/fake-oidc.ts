// A local stand-in for GitHub's Actions OIDC issuer (B11 tests and the e2e): an RSA key, a JWKS endpoint at
// `<issuer>/.well-known/jwks`, and `sign(claims)` minting RS256 tokens like GitHub's. Test and dev use only.
import { generateKeyPairSync, sign as rsaSign, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeOidcIssuer {
  /** e.g. http://127.0.0.1:43123 */
  issuer: string;
  /** Mint a token. Unset iss/aud/iat/nbf/exp are filled in (aud `ahal`, 5 minutes). */
  sign(claims: Record<string, unknown>, options?: { kid?: string; key?: KeyObject }): string;
  /** JWKS requests served so far. */
  jwksRequests(): number;
  close(): Promise<void>;
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

export async function startFakeOidcIssuer(
  options: { now?: () => number } = {},
): Promise<FakeOidcIssuer> {
  const now = options.now ?? Date.now;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'fake-key-1';
  let requests = 0;
  const server: Server = createServer((req, res) => {
    if (req.url === '/.well-known/jwks') {
      requests++;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          keys: [{ ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer,
    sign(claims, o = {}) {
      const t = Math.floor(now() / 1000);
      const payload = { iss: issuer, aud: 'ahal', iat: t, nbf: t, exp: t + 300, ...claims };
      const head = b64({ alg: 'RS256', typ: 'JWT', kid: o.kid ?? kid });
      const body = b64(payload);
      const sig = rsaSign('RSA-SHA256', Buffer.from(`${head}.${body}`), o.key ?? privateKey);
      return `${head}.${body}.${sig.toString('base64url')}`;
    },
    jwksRequests: () => requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Claims of a GitHub Actions run (repository_id and run_id are strings, as GitHub sends them). */
export const actionsClaims = (c: {
  repositoryId: number;
  repository: string;
  ref: string;
  sha: string;
  eventName?: string;
  runId?: number;
}): Record<string, unknown> => ({
  sub: `repo:${c.repository}:ref:${c.ref}`,
  repository_id: String(c.repositoryId),
  repository: c.repository,
  repository_owner: c.repository.split('/')[0],
  ref: c.ref,
  sha: c.sha,
  event_name: c.eventName ?? (c.ref.startsWith('refs/pull/') ? 'pull_request' : 'push'),
  run_id: String(c.runId ?? 1),
});
