export class NoOidcError extends Error {
    name = 'NoOidcError';
}
export async function requestIdToken(env, audience, doFetch = fetch) {
    const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    if (!url || !bearer)
        throw new NoOidcError('no OIDC token available (needs permissions: id-token: write; fork PRs have none)');
    const u = new URL(url);
    u.searchParams.set('audience', audience);
    const res = await doFetch(u, {
        headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok)
        throw new NoOidcError(`OIDC token request failed (${res.status})`);
    const body = (await res.json());
    if (typeof body.value !== 'string' || body.value === '')
        throw new NoOidcError('OIDC token response had no value');
    return body.value;
}
