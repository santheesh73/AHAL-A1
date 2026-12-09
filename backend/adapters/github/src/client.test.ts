import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { appJwt, createGitHubAppClient, isRetryable } from './client.js';
import { GitHubApiError } from './issues.js';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers });

describe('GitHub App client', () => {
  it('signs an RS256 App JWT that is valid for 9 minutes from 60 s ago', () => {
    const jwt = appJwt('123', pem, 1_700_000_000_000);
    const [h, b, sig] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    expect(JSON.parse(Buffer.from(b!, 'base64url').toString())).toEqual({
      iat: 1_699_999_940,
      exp: 1_700_000_540,
      iss: '123',
    });
    const v = createVerify('RSA-SHA256');
    v.update(`${h}.${b}`);
    expect(v.verify(createPublicKey(pem), Buffer.from(sig!, 'base64url'))).toBe(true);
  });

  it('caches installation tokens until 5 minutes before expiry and authenticates calls', async () => {
    let now = Date.parse('2026-12-06T10:00:00Z');
    const calls: { url: string; auth: string | null; body: string | null }[] = [];
    const fetchFake = ((url: string, init: RequestInit) => {
      const auth = new Headers(init.headers).get('authorization');
      calls.push({ url, auth, body: (init.body as string | undefined) ?? null });
      if (url.endsWith('/access_tokens'))
        return Promise.resolve(
          json(201, { token: `tok${calls.length}`, expires_at: '2026-12-06T11:00:00Z' }),
        );
      return Promise.resolve(json(200, { ok: true }));
    }) as unknown as typeof fetch;
    const c = createGitHubAppClient({
      appId: '1',
      privateKey: pem,
      baseUrl: 'http://gh/',
      fetch: fetchFake,
      now: () => now,
    });
    expect(await c.request(7, 'GET', '/repos/o/r')).toEqual({ ok: true });
    await c.request(7, 'POST', '/repos/o/r/check-runs', { a: 1 });
    expect(calls.map((x) => x.url)).toEqual([
      'http://gh/app/installations/7/access_tokens',
      'http://gh/repos/o/r',
      'http://gh/repos/o/r/check-runs',
    ]);
    expect(calls[0]!.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(calls[1]!.auth).toBe('token tok1');
    expect(calls[2]!.body).toBe('{"a":1}');
    now = Date.parse('2026-12-06T10:56:00Z'); // within 5 min of expiry → new token
    await c.request(7, 'GET', '/x');
    expect(calls.filter((x) => x.url.endsWith('/access_tokens'))).toHaveLength(2);
    // A narrowed token is requested (and cached) separately, with GitHub's access_tokens body.
    now = Date.parse('2026-12-06T10:00:00Z');
    const scope = { repositories: ['r'], permissions: { contents: 'read' as const } };
    const scoped = await c.installationToken(7, scope);
    expect(await c.installationToken(7, scope)).toBe(scoped);
    expect(calls.filter((x) => x.url.endsWith('/access_tokens'))).toHaveLength(3);
    expect(calls.filter((x) => x.url.endsWith('/access_tokens')).at(-1)!.body).toBe(
      '{"repositories":["r"],"permissions":{"contents":"read"}}',
    );
  });

  it('calls App endpoints with the JWT and follows Link pagination', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const c = createGitHubAppClient({
      appId: '1',
      privateKey: pem,
      baseUrl: 'http://gh',
      fetch: ((url: string, init: RequestInit) => {
        seen.push({ url, auth: new Headers(init.headers).get('authorization') });
        return Promise.resolve(
          json(200, [{ id: 1 }], {
            link: '<http://gh/app/hook/deliveries?cursor=abc>; rel="next", <http://gh/x>; rel="last"',
          }),
        );
      }) as unknown as typeof fetch,
    });
    expect(await c.appPage('/app/hook/deliveries?per_page=100')).toEqual({
      body: [{ id: 1 }],
      next: '/app/hook/deliveries?cursor=abc',
    });
    expect(seen[0]!.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(c.appId).toBe('1');
  });

  it('maps failures to GitHubApiError without leaking secrets, and says which are retryable', async () => {
    const respond = (status: number, headers: Record<string, string> = {}) =>
      createGitHubAppClient({
        appId: '1',
        privateKey: pem,
        fetch: ((url: string) =>
          Promise.resolve(
            url.endsWith('/access_tokens')
              ? json(201, { token: 'secret-token', expires_at: '2999-01-01T00:00:00Z' })
              : json(status, {}, headers),
          )) as unknown as typeof fetch,
      });
    const err = await respond(502)
      .request(1, 'GET', '/repos/o/r?token=x')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubApiError);
    expect(String((err as Error).message)).toBe('GitHub GET /repos/o/r failed with 502');
    expect(isRetryable(err)).toBe(true);
    const limited = await respond(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '99' })
      .request(1, 'GET', '/x')
      .catch((e: unknown) => e);
    expect(isRetryable(limited)).toBe(true);
    expect(
      isRetryable(
        await respond(404)
          .request(1, 'GET', '/x')
          .catch((e: unknown) => e),
      ),
    ).toBe(false);
    expect(isRetryable(new Error('x'))).toBe(false);
    expect(await respond(204).request(1, 'PATCH', '/x', {})).toBeNull();
  });

  it('rejects a bad key without echoing it', () => {
    expect(() => createGitHubAppClient({ appId: '1', privateKey: 'not-a-key-SECRET' })).toThrow(
      /^GitHub App private key is not a valid PEM key$/,
    );
  });

  describe('download', () => {
    const tokenOk = () =>
      Promise.resolve(json(201, { token: 'tok', expires_at: '2026-12-06T11:00:00Z' }));
    const setup = (respond: (url: string) => Response) => {
      const calls: { url: string; auth: string | null }[] = [];
      const fetchFake = ((url: string | URL, init: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/access_tokens')) return tokenOk();
        calls.push({ url: u, auth: new Headers(init.headers).get('authorization') });
        return Promise.resolve(respond(u));
      }) as unknown as typeof fetch;
      const c = createGitHubAppClient({
        appId: '1',
        privateKey: pem,
        baseUrl: 'https://api.gh.test',
        fetch: fetchFake,
        now: () => Date.parse('2026-12-06T10:00:00Z'),
      });
      return { c, calls };
    };
    const limits = { maxBytes: 10, timeoutMs: 5_000 };

    it('follows the redirect to storage without the token', async () => {
      const { c, calls } = setup((u) =>
        u.startsWith('https://api.gh.test')
          ? new Response(null, { status: 302, headers: { location: 'https://blob.test/a?sig=x' } })
          : new Response(Buffer.from('PK123')),
      );
      const r = await c.download(7, '/repos/o/r/actions/artifacts/5/zip', limits);
      expect(r).toEqual({ status: 'ok', bytes: Buffer.from('PK123') });
      expect(calls).toEqual([
        { url: 'https://api.gh.test/repos/o/r/actions/artifacts/5/zip', auth: 'token tok' },
        { url: 'https://blob.test/a?sig=x', auth: null },
      ]);
    });

    it('stops at the size limit, declared or streamed', async () => {
      const big = setup(() => new Response(Buffer.alloc(11)));
      expect(await big.c.download(7, '/x', limits)).toEqual({ status: 'too_large' });
      const declared = setup(
        () => new Response(Buffer.alloc(1), { headers: { 'content-length': '999' } }),
      );
      expect(await declared.c.download(7, '/x', limits)).toEqual({ status: 'too_large' });
    });

    it('reports expired artifacts as gone and refuses a non-https redirect', async () => {
      expect(
        await setup(() => new Response(null, { status: 410 })).c.download(7, '/x', limits),
      ).toEqual({
        status: 'gone',
      });
      const plain = setup(
        () => new Response(null, { status: 302, headers: { location: 'http://blob.test/a' } }),
      );
      await expect(plain.c.download(7, '/x', limits)).rejects.toThrow(/non-https/);
      const err = setup(() => new Response(null, { status: 502 }));
      await expect(err.c.download(7, '/x', limits)).rejects.toSatisfy(isRetryable);
    });
  });
});
