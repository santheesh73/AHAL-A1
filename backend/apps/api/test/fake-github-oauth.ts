// A fake GitHub for the dashboard's user-to-server calls (B7): the OAuth consent page (approves at once), the token
// exchange and refresh, GET /user and the two installation listings. Used by the API's integration tests and, through
// `pnpm --filter @ahal/api dev:fake-github`, for a local login against the seeded mock world. Tokens expire like
// GitHub's "expiring user tokens"; a refresh token is single-use; revoking a user's tokens makes every call 401.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
}

export interface FakeInstallation {
  id: number;
  accountLogin: string;
  accountType: 'Organization' | 'User';
  /** Repositories of this installation, with each user's permission (absent: no access). */
  repos: {
    id: number;
    fullName: string;
    access: Record<string, 'read' | 'maintain' | 'admin'>;
  }[];
}

export interface FakeGitHubOAuth {
  url: string;
  users: Map<string, FakeUser>;
  installations: FakeInstallation[];
  /** The next consent (`/login/oauth/authorize`) logs in as this user, or cancels (`null`). */
  loginAs: string | null;
  /** A code GitHub would hand to the callback for `login` (test shortcut for the consent redirect). */
  issueCode(login: string): string;
  /** Revokes every token of a user (as when the user revokes the App's authorisation). */
  revoke(login: string): void;
  /** Access token lifetime in seconds (default 8 h, as GitHub). */
  tokenTtlS: number;
  /** How many API calls each path received. */
  calls: string[];
  /** When set, the installation listings answer this status (a GitHub outage). */
  failListings: number | null;
  /** With `failListings`: the failure is a rate limit that resets at this Unix time (seconds). */
  rateLimitReset: number | null;
  /** When set, GET /user answers this status. */
  failUser: number | null;
  close(): Promise<void>;
}

const send = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  return (req.headers['content-type'] ?? '').includes('json')
    ? (JSON.parse(text) as Record<string, string>)
    : Object.fromEntries(new URLSearchParams(text));
}

export async function startFakeGitHubOAuth(options: {
  clientId: string;
  clientSecret: string;
  /** Where the consent page redirects (the API's E02 URL). */
  callbackUrl?: string;
  port?: number;
  now?: () => number;
}): Promise<FakeGitHubOAuth> {
  const now = options.now ?? Date.now;
  const codes = new Map<string, string>();
  const access = new Map<string, { login: string; expires: number }>();
  const refresh = new Map<string, string>();
  const token = (p: string) => `${p}_${randomBytes(12).toString('hex')}`;

  const fake: FakeGitHubOAuth = {
    url: '',
    users: new Map(),
    installations: [],
    loginAs: null,
    tokenTtlS: 8 * 3600,
    calls: [],
    failListings: null,
    rateLimitReset: null,
    failUser: null,
    issueCode(login) {
      const code = token('code');
      codes.set(code, login);
      return code;
    },
    revoke(login) {
      for (const [t, a] of access) if (a.login === login) access.delete(t);
      for (const [t, l] of refresh) if (l === login) refresh.delete(t);
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };

  const grant = (res: ServerResponse, login: string) => {
    const at = token('ghu');
    const rt = token('ghr');
    access.set(at, { login, expires: now() + fake.tokenTtlS * 1000 });
    refresh.set(rt, login);
    send(res, 200, {
      access_token: at,
      expires_in: fake.tokenTtlS,
      refresh_token: rt,
      refresh_token_expires_in: 15_897_600,
      token_type: 'bearer',
      scope: '',
    });
  };

  const userOf = (req: IncomingMessage): FakeUser | null => {
    const auth = req.headers.authorization ?? '';
    const a = access.get(auth.replace(/^Bearer /, ''));
    if (!a || a.expires <= now()) return null;
    return fake.users.get(a.login) ?? null;
  };

  const permissions = (level: 'read' | 'maintain' | 'admin') => ({
    admin: level === 'admin',
    maintain: level === 'maintain' || level === 'admin',
    push: level !== 'read',
    triage: level !== 'read',
    pull: true,
  });

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      fake.calls.push(url.pathname);
      if (req.method === 'GET' && url.pathname === '/login/oauth/authorize') {
        const state = url.searchParams.get('state') ?? '';
        const target = new URL(
          options.callbackUrl ?? 'http://localhost:4000/api/v1/auth/github/callback',
        );
        if (url.searchParams.get('client_id') !== options.clientId) return send(res, 404, {});
        if (fake.loginAs === null) target.searchParams.set('error', 'access_denied');
        else target.searchParams.set('code', fake.issueCode(fake.loginAs));
        target.searchParams.set('state', state);
        res.writeHead(302, { location: target.toString() });
        return res.end();
      }
      if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
        const body = await readBody(req);
        if (body.client_id !== options.clientId || body.client_secret !== options.clientSecret)
          return send(res, 200, { error: 'incorrect_client_credentials' });
        if (body.grant_type === 'refresh_token') {
          const login = refresh.get(body.refresh_token ?? '');
          if (!login) return send(res, 200, { error: 'bad_refresh_token' });
          refresh.delete(body.refresh_token!);
          return grant(res, login);
        }
        const login = codes.get(body.code ?? '');
        if (!login) return send(res, 200, { error: 'bad_verification_code' });
        codes.delete(body.code!);
        return grant(res, login);
      }

      const user = userOf(req);
      if (!user) return send(res, 401, { message: 'Bad credentials' });
      if (url.pathname === '/user' && fake.failUser !== null)
        return send(res, fake.failUser, { message: 'Server Error' });
      if (url.pathname === '/user')
        return send(res, 200, {
          id: user.id,
          login: user.login,
          name: user.name,
          avatar_url: user.avatarUrl,
        });
      const visible = fake.installations.filter((i) =>
        i.repos.some((r) => r.access[user.login] !== undefined),
      );
      if (fake.failListings !== null && url.pathname.startsWith('/user/installations'))
        return send(
          res,
          fake.failListings,
          { message: 'Server Error' },
          fake.rateLimitReset === null
            ? {}
            : {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': String(fake.rateLimitReset),
              },
        );
      if (url.pathname === '/user/installations')
        return send(res, 200, {
          total_count: visible.length,
          installations: visible.map((i) => ({
            id: i.id,
            account: { login: i.accountLogin, type: i.accountType },
          })),
        });
      const m = url.pathname.match(/^\/user\/installations\/(\d+)\/repositories$/);
      const inst = m ? visible.find((i) => i.id === Number(m[1])) : undefined;
      if (inst) {
        const repos = inst.repos.filter((r) => r.access[user.login] !== undefined);
        return send(res, 200, {
          total_count: repos.length,
          repositories: repos.map((r) => ({
            id: r.id,
            full_name: r.fullName,
            private: true,
            permissions: permissions(r.access[user.login]!),
          })),
        });
      }
      return send(res, 404, { message: 'Not Found' });
    })().catch((e: unknown) => send(res, 500, { message: String(e) }));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
