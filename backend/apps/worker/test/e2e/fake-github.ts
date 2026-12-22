// A fake GitHub REST API (node:http) for the local end-to-end harness (B6). It implements just the calls AHAL makes:
// installation tokens (the App JWT is verified with the App's public key), check runs, issue comments and PR reads,
// and (B8) GitHub Actions runs, jobs and artifacts, an artifact zip served through a redirect to unauthenticated
// storage (as GitHub does), and branch heads.
// Every call's token is checked against the App's declared permissions (APP_PERMISSIONS) and the token's own scope,
// as GitHub does, and recorded with a timestamp, so tests can assert what was written and when.
import { createPublicKey, createVerify, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { APP_PERMISSIONS, type PermissionLevel } from '@ahal/github';

export interface RecordedCall {
  at: number;
  method: string;
  path: string;
  body: unknown;
  status: number;
}

export interface FakeCheckRun {
  id: number;
  owner: string;
  repo: string;
  headSha: string;
  status: 'in_progress' | 'completed';
  conclusion: string | null;
  title: string | null;
  summary: string | null;
  createdAt: number;
  completedAt: number | null;
}

export interface FakeComment {
  id: number;
  /** The App that wrote it (AHAL's App ID), or null for a person's comment. */
  appId: number | null;
  owner: string;
  repo: string;
  prNumber: number;
  body: string;
  /** Every body this comment had, in order. */
  history: string[];
}

/** A workflow run as `GET /repos/{o}/{r}/actions/runs/{id}` returns it (the fields AHAL reads). */
export interface FakeWorkflowRun {
  id: number;
  name: string;
  head_sha: string;
  head_branch: string;
  event: string;
  run_attempt: number;
  status: 'completed' | 'in_progress';
  conclusion: string | null;
  run_started_at: string;
  updated_at: string;
  pull_requests: { number: number }[];
}

export interface FakeJob {
  id: number;
  name: string;
  conclusion: string | null;
  started_at: string;
  completed_at: string;
}

export interface FakeActions {
  runs: Map<number, FakeWorkflowRun>;
  /** Jobs per `${runId}.${attempt}`. */
  jobs: Map<string, FakeJob[]>;
  artifacts: Map<number, { id: number; name: string; size_in_bytes: number; expired: boolean }[]>;
  /** Artifact zips, served by a storage origin of their own at `/_blob/{id}` after the API's redirect. */
  blobs: Map<number, Buffer>;
}

export interface FakeGitHub {
  url: string;
  actions: FakeActions;
  /** Branch heads served by `GET /repos/{o}/{r}/branches/{b}` (unknown → 404). */
  branches: Map<string, string>;
  calls: RecordedCall[];
  checkRuns: FakeCheckRun[];
  comments: FakeComment[];
  /** New comments get 403, as on a locked conversation. */
  refuseNewComments: boolean;
  /** PR heads served by `GET /repos/{o}/{r}/pulls/{n}` (default: open, unknown head → 404). */
  pulls: Map<number, { headSha: string; open: boolean }>;
  /** A comment written by a person (not the App), e.g. one that pastes AHAL's marker. */
  addUserComment(owner: string, repo: string, prNumber: number, body: string): FakeComment;
  /** Resolves when a check run for `headSha` is completed (or rejects after `timeoutMs`). */
  waitForCompletedCheck(headSha: string, timeoutMs: number): Promise<FakeCheckRun>;
  close(): Promise<void>;
}

function verifyJwt(jwt: string, key: KeyObject, appId: string, nowS: number): boolean {
  const [head, body, sig] = jwt.split('.');
  if (!head || !body || !sig) return false;
  const v = createVerify('RSA-SHA256');
  v.update(`${head}.${body}`);
  if (!v.verify(key, Buffer.from(sig, 'base64url'))) return false;
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
    iss?: string;
    iat?: number;
    exp?: number;
  };
  return (
    claims.iss === appId &&
    typeof claims.iat === 'number' &&
    typeof claims.exp === 'number' &&
    claims.iat <= nowS &&
    claims.exp > nowS &&
    claims.exp - claims.iat <= 600
  );
}

const readBody = (req: IncomingMessage): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : undefined);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
    req.on('error', reject);
  });

export async function startFakeGitHub(options: {
  appId: string;
  /** PEM of the App's private key (its public half verifies the JWT). */
  privateKey: string;
}): Promise<FakeGitHub> {
  const publicKey = createPublicKey(options.privateKey);
  /** Token → what it may do (permissions, and repository names when narrowed). */
  const tokens = new Map<
    string,
    { permissions: Record<string, PermissionLevel>; repositories: string[] | null }
  >();
  const pulls = new Map<number, { headSha: string; open: boolean }>();
  const actions: FakeActions = {
    runs: new Map(),
    jobs: new Map(),
    artifacts: new Map(),
    blobs: new Map(),
  };
  const branches = new Map<string, string>();
  const allows = (granted: PermissionLevel | undefined, need: PermissionLevel) =>
    granted === 'write' || (granted === 'read' && need === 'read');
  const calls: RecordedCall[] = [];
  const checkRuns: FakeCheckRun[] = [];
  const comments: FakeComment[] = [];
  let refuseNewComments = false;
  const waiters: { sha: string; resolve: (c: FakeCheckRun) => void }[] = [];
  let nextId = 1000;
  let tokenSeq = 0;

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
    return status;
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake');
    const method = req.method ?? 'GET';
    const body = await readBody(req);
    const auth = req.headers.authorization ?? '';
    const record = (status: number) =>
      calls.push({ at: Date.now(), method, path: url.pathname + url.search, body, status });

    let m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
    if (m && method === 'POST') {
      const jwt = auth.replace(/^Bearer /, '');
      if (!verifyJwt(jwt, publicKey, options.appId, Math.floor(Date.now() / 1000)))
        return void record(send(res, 401, { message: 'A JSON web token could not be decoded' }));
      // A narrowed token may only ask for what the App was granted.
      const req = (body ?? {}) as {
        repositories?: string[];
        permissions?: Record<string, PermissionLevel>;
      };
      const granted: Record<string, PermissionLevel> = { ...APP_PERMISSIONS };
      for (const [k, v] of Object.entries(req.permissions ?? {}))
        if (!allows(granted[k], v))
          return void record(send(res, 422, { message: `permission ${k}:${v} not granted` }));
      const token = `ghs_fake${++tokenSeq}`;
      tokens.set(token, {
        permissions: req.permissions ? { ...req.permissions } : granted,
        repositories: req.repositories ?? null,
      });
      return void record(
        send(res, 201, { token, expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
      );
    }

    const grant = tokens.get(auth.replace(/^token /, ''));
    if (!grant) return void record(send(res, 401, { message: 'Bad credentials' }));
    /** GitHub's 403 when the token lacks the permission (any of `perms`) or the repository. */
    const forbidden = (repo: string, need: PermissionLevel, ...perms: string[]) =>
      (grant.repositories !== null && !grant.repositories.includes(repo)) ||
      !perms.some((p) => allows(grant.permissions[p], need))
        ? (record(send(res, 403, { message: 'Resource not accessible by integration' })), true)
        : false;
    const level = (m: string): PermissionLevel => (m === 'GET' ? 'read' : 'write');

    m = /^\/repos\/([^/]+)\/([^/]+)\/check-runs$/.exec(url.pathname);
    if (m && method === 'POST') {
      if (forbidden(m[2]!, 'write', 'checks')) return;
      const b = body as { name: string; head_sha: string; status: 'in_progress' };
      const run: FakeCheckRun = {
        id: ++nextId,
        owner: m[1]!,
        repo: m[2]!,
        headSha: b.head_sha,
        status: b.status,
        conclusion: null,
        title: null,
        summary: null,
        createdAt: Date.now(),
        completedAt: null,
      };
      checkRuns.push(run);
      return void record(
        send(res, 201, {
          id: run.id,
          html_url: `https://github.test/${run.owner}/${run.repo}/runs/${run.id}`,
        }),
      );
    }

    m = /^\/repos\/([^/]+)\/([^/]+)\/check-runs\/(\d+)$/.exec(url.pathname);
    if (m) {
      if (forbidden(m[2]!, level(method), 'checks')) return;
      const run = checkRuns.find((r) => r.id === Number(m![3]));
      if (!run) return void record(send(res, 404, { message: 'Not Found' }));
      if (method === 'GET')
        return void record(send(res, 200, { id: run.id, output: { summary: run.summary } }));
      if (method === 'PATCH') {
        const b = body as {
          status: 'completed';
          conclusion: string;
          output: { title: string; summary: string };
        };
        Object.assign(run, {
          status: b.status,
          conclusion: b.conclusion,
          title: b.output.title,
          summary: b.output.summary,
          completedAt: Date.now(),
        });
        for (const w of waiters.splice(0))
          if (w.sha === run.headSha && run.status === 'completed') w.resolve(run);
          else waiters.push(w);
        return void record(send(res, 200, { id: run.id }));
      }
    }

    m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/.exec(url.pathname);
    if (m) {
      const [owner, repo, pr] = [m[1]!, m[2]!, Number(m[3])];
      // PR comments are issue comments: either permission works.
      if (forbidden(repo, level(method), 'issues', 'pull_requests')) return;
      const mine = comments.filter(
        (c) => c.owner === owner && c.repo === repo && c.prNumber === pr,
      );
      if (method === 'GET') {
        const perPage = Number(url.searchParams.get('per_page') ?? 30);
        const page = Number(url.searchParams.get('page') ?? 1);
        const slice = mine.slice((page - 1) * perPage, page * perPage);
        return void record(
          send(
            res,
            200,
            slice.map((c) => ({
              id: c.id,
              body: c.body,
              html_url: commentUrl(c),
              performed_via_github_app: c.appId === null ? null : { id: c.appId },
            })),
          ),
        );
      }
      if (method === 'POST') {
        if (refuseNewComments)
          return void record(send(res, 403, { message: 'Conversation is locked' }));
        const c: FakeComment = {
          id: ++nextId,
          appId: Number(options.appId),
          owner,
          repo,
          prNumber: pr,
          body: (body as { body: string }).body,
          history: [],
        };
        c.history.push(c.body);
        comments.push(c);
        return void record(send(res, 201, { id: c.id, body: c.body, html_url: commentUrl(c) }));
      }
    }

    m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/comments\/(\d+)$/.exec(url.pathname);
    if (m && method === 'PATCH') {
      const [repoName, commentId] = [m[2]!, Number(m[3])];
      if (forbidden(repoName, 'write', 'issues', 'pull_requests')) return;
      const c = comments.find((x) => x.id === commentId);
      if (!c) return void record(send(res, 404, { message: 'Not Found' }));
      // GitHub: an App cannot edit someone else's comment.
      if (c.appId !== Number(options.appId))
        return void record(send(res, 403, { message: 'Resource not accessible by integration' }));
      c.body = (body as { body: string }).body;
      c.history.push(c.body);
      return void record(send(res, 200, { id: c.id, body: c.body, html_url: commentUrl(c) }));
    }

    m = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(url.pathname);
    if (m && method === 'GET') {
      if (forbidden(m[2]!, 'read', 'pull_requests')) return;
      const pr = pulls.get(Number(m[3]));
      if (!pr) return void record(send(res, 404, { message: 'Not Found' }));
      return void record(
        send(res, 200, {
          number: Number(m[3]),
          state: pr.open ? 'open' : 'closed',
          head: { sha: pr.headSha },
        }),
      );
    }

    m = /^\/repos\/([^/]+)\/([^/]+)\/actions\/(.+)$/.exec(url.pathname);
    if (m && method === 'GET') {
      if (forbidden(m[2]!, 'read', 'actions')) return;
      const rest = m[3]!;
      const perPage = Number(url.searchParams.get('per_page') ?? 30);
      const page = Number(url.searchParams.get('page') ?? 1);
      const paged = (key: string, items: unknown[]) =>
        send(res, 200, {
          total_count: items.length,
          [key]: items.slice((page - 1) * perPage, page * perPage),
        });
      let a = /^runs\/(\d+)$/.exec(rest);
      if (a) {
        const run = actions.runs.get(Number(a[1]));
        return void record(run ? send(res, 200, run) : send(res, 404, { message: 'Not Found' }));
      }
      a = /^runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(rest);
      if (a) return void record(paged('jobs', actions.jobs.get(`${a[1]}.${a[2]}`) ?? []));
      a = /^runs\/(\d+)\/artifacts$/.exec(rest);
      if (a) return void record(paged('artifacts', actions.artifacts.get(Number(a[1])) ?? []));
      a = /^artifacts\/(\d+)\/zip$/.exec(rest);
      if (a) {
        if (!actions.blobs.has(Number(a[1])))
          return void record(send(res, 410, { message: 'Artifact has expired' }));
        res.writeHead(302, { location: `${storageUrl}/_blob/${a[1]}` });
        res.end();
        return void record(302);
      }
    }

    m = /^\/repos\/([^/]+)\/([^/]+)\/branches\/([^/]+)$/.exec(url.pathname);
    if (m && method === 'GET') {
      if (forbidden(m[2]!, 'read', 'contents', 'metadata')) return;
      const sha = branches.get(decodeURIComponent(m[3]!));
      if (!sha) return void record(send(res, 404, { message: 'Branch not found' }));
      return void record(send(res, 200, { name: m[3], commit: { sha } }));
    }

    record(send(res, 404, { message: `fake GitHub has no route for ${method} ${url.pathname}` }));
  }

  const commentUrl = (c: FakeComment) =>
    `https://github.test/${c.owner}/${c.repo}/pull/${c.prNumber}#issuecomment-${c.id}`;

  // Artifact storage (B8): another origin, as GitHub's redirect target is. No GitHub token is needed or wanted there —
  // the request's Authorization header is recorded, so a test can assert the installation token never left the API.
  const storage: Server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://storage').pathname;
    const m = /^\/_blob\/(\d+)$/.exec(path);
    const blob = m && req.method === 'GET' ? actions.blobs.get(Number(m[1])) : undefined;
    calls.push({
      at: Date.now(),
      method: req.method ?? 'GET',
      path,
      body: { authorization: req.headers.authorization ?? null },
      status: blob ? 200 : 404,
    });
    if (!blob) return void send(res, 404, { message: 'Not Found' });
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': blob.length });
    res.end(blob);
  });
  await new Promise<void>((resolve) => storage.listen(0, '127.0.0.1', resolve));
  const storageUrl = `http://127.0.0.1:${(storage.address() as AddressInfo).port}`;

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (!res.headersSent) send(res, 500, { message: String(e) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    actions,
    branches,
    calls,
    checkRuns,
    comments,
    get refuseNewComments() {
      return refuseNewComments;
    },
    set refuseNewComments(v) {
      refuseNewComments = v;
    },
    pulls,
    addUserComment(owner, repo, prNumber, body) {
      const c: FakeComment = {
        id: ++nextId,
        appId: null,
        owner,
        repo,
        prNumber,
        body,
        history: [body],
      };
      comments.push(c);
      return c;
    },
    waitForCompletedCheck(headSha, timeoutMs) {
      const done = checkRuns.find((r) => r.headSha === headSha && r.status === 'completed');
      if (done) return Promise.resolve(done);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`no completed check for ${headSha} within ${timeoutMs} ms`)),
          timeoutMs,
        );
        waiters.push({
          sha: headSha,
          resolve: (c) => {
            clearTimeout(timer);
            resolve(c);
          },
        });
      });
    },
    close: async () => {
      await new Promise<void>((resolve) => storage.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    },
  };
}
