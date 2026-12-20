// The job's GitHub Actions OIDC token (needs `permissions: id-token: write`). Fork PRs and jobs without the permission
// have no ACTIONS_ID_TOKEN_REQUEST_URL: the caller then falls back (select-tests → run everything).
import type { Env } from './io.js';

export class NoOidcError extends Error {
  override readonly name = 'NoOidcError';
}

export async function requestIdToken(
  env: Env,
  audience: string,
  doFetch: typeof fetch = fetch,
): Promise<string> {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer)
    throw new NoOidcError(
      'no OIDC token available (needs permissions: id-token: write; fork PRs have none)',
    );
  const u = new URL(url);
  u.searchParams.set('audience', audience);
  const res = await doFetch(u, {
    headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new NoOidcError(`OIDC token request failed (${res.status})`);
  const body = (await res.json()) as { value?: unknown };
  if (typeof body.value !== 'string' || body.value === '')
    throw new NoOidcError('OIDC token response had no value');
  return body.value;
}
