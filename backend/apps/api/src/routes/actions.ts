// S05 POST /actions/coverage and S06 GET /actions/selected-tests (B11, ADR 0021): the endpoints AHAL's GitHub Actions
// call. No session: the workflow's own GitHub Actions OIDC token names the repository. The token is never logged;
// logs carry the repository, run ID and counts only. Coverage is paths and line numbers, never source.
import { randomBytes } from 'node:crypto';
import { gunzip } from 'node:zlib';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import {
  base32,
  COVERAGE_UPLOAD_LIMITS,
  CoverageUploadRequestSchema,
  endpointById,
  ID_PREFIXES,
  type FieldError,
  type SelectedTestsResponse,
} from '@ahal/contracts';
import {
  actionsRepo,
  actionsSettings,
  headAnalysis,
  latestBacktestForDashboard,
  saveCoverageUpload,
  withTenant,
  type ActionsRepo,
  type DbClient,
} from '@ahal/db';

import { OidcError, type ActionsClaims, type OidcVerifier } from '../auth/oidc.js';
import { HttpProblem, sendProblem } from '../problem.js';
import { gateOf } from './v1/repos.js';

export interface ActionsDeps {
  db: DbClient;
  verifier: OidcVerifier;
  /** Injectable for tests. */
  now?: () => Date;
}

/** Per repository per hour (Contract.md §14). Per API instance: a soft limit that only stops runaway loops. */
export const ACTIONS_RATE_LIMITS = { S05: 30, S06: 600 } as const;
const HOUR_MS = 3_600_000;

/** `cov_` + 10 chars of upload time + 16 random chars (ULID-like, like dismissal IDs). */
export const newCoverageUploadId = (now: Date): string =>
  ID_PREFIXES.coverageUpload +
  base32(BigInt(now.getTime()), 10) +
  base32(BigInt(`0x${randomBytes(10).toString('hex')}`), 16);

const gunzipLimited = (buf: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    gunzip(buf, { maxOutputLength: COVERAGE_UPLOAD_LIMITS.maxBytes }, (err, out) =>
      err ? reject(err) : resolve(out),
    ),
  );

/** Fixed hourly windows per (endpoint, repository). */
function createRepoLimiter() {
  const windows = new Map<string, { start: number; count: number }>();
  return (key: string, max: number, nowMs: number): number | null => {
    const w = windows.get(key);
    if (!w || nowMs - w.start >= HOUR_MS) {
      if (windows.size > 50_000) windows.clear();
      windows.set(key, { start: nowMs, count: 1 });
      return null;
    }
    w.count++;
    return w.count > max ? Math.ceil((w.start + HOUR_MS - nowMs) / 1000) : null;
  };
}

/** `selected` only when every condition holds; otherwise `all` with the first reason, or `pending`. */
export function decideSelection(input: {
  enforce: boolean;
  gate: { eligible: boolean; reason: string | null };
  analysis: Awaited<ReturnType<typeof headAnalysis>>;
}): SelectedTestsResponse {
  const all = (reason: string): SelectedTestsResponse => ({
    mode: 'all',
    reason,
    runner: null,
    command: null,
    files: [],
  });
  if (!input.enforce) return all('enforced test selection is off for this repository');
  if (!input.gate.eligible) return all(`gate not met: ${input.gate.reason ?? 'not eligible'}`);
  const a = input.analysis;
  if (a.state === 'none' || a.state === 'queued' || a.state === 'running')
    return {
      mode: 'pending',
      reason: a.state === 'none' ? 'no analysis of this head yet' : `analysis ${a.state}`,
      runner: null,
      command: null,
      files: [],
    };
  if (a.state === 'failed') return all('the analysis of this head failed');
  if (a.state === 'superseded') return all('the analysis of this head was superseded');
  if (a.state === 'over_budget') return all('the analysis was over budget');
  if (!('report' in a) || a.state === 'partial' || !a.report || a.report.status !== 'completed')
    return all('the prediction is partial');
  const t = a.report.tests;
  if (t.runner === 'unknown') return all('test runner unknown');
  const files = [...new Set(t.selected.map((s) => s.file))].sort();
  if (files.length === 0) return all('no tests selected; running everything');
  return {
    mode: 'selected',
    reason: `enforced: ${files.length} of ${t.totalTestFiles} test files`,
    runner: t.runner,
    command: t.command,
    files,
  };
}

export async function registerActionsRoutes(
  app: FastifyInstance,
  deps?: ActionsDeps,
): Promise<void> {
  const now = deps?.now ?? (() => new Date());
  const limited = createRepoLimiter();

  async function authenticate(request: FastifyRequest): Promise<ActionsClaims> {
    const header = request.headers.authorization;
    const token =
      typeof header === 'string' && /^Bearer \S+$/.test(header) ? header.slice(7) : null;
    if (!token || !deps)
      throw new HttpProblem('unauthenticated', 'A GitHub Actions OIDC token is required.');
    try {
      return await deps.verifier.verify(token);
    } catch (e) {
      if (!(e instanceof OidcError)) throw e;
      request.log.info({ reason: e.message }, 'actions token rejected');
      throw new HttpProblem('unauthenticated', 'The GitHub Actions OIDC token is not valid.');
    }
  }

  async function repoOf(request: FastifyRequest, claims: ActionsClaims): Promise<ActionsRepo> {
    const repo = await actionsRepo(deps!.db, claims.repositoryId);
    if (!repo) {
      request.log.info({ repository: claims.repository }, 'actions call for an unknown repository');
      throw new HttpProblem('not_found', 'This repository is not set up with AHAL.');
    }
    return repo;
  }

  function rateLimit(id: 'S05' | 'S06', repo: ActionsRepo): void {
    const retry = limited(`${id}:${repo.repoId}`, ACTIONS_RATE_LIMITS[id], now().getTime());
    if (retry !== null)
      throw new HttpProblem(
        'rate_limited',
        `More than ${ACTIONS_RATE_LIMITS[id]} requests per hour for this repository; retry after ${retry} s.`,
      );
  }

  await app.register((scope, _options, done) => {
    // S05 reads the raw (possibly gzip) bytes itself: the caps apply to the decompressed body.
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: COVERAGE_UPLOAD_LIMITS.maxBytes },
      (_req, body, next) => next(null, body),
    );

    scope.post(
      '/actions/coverage',
      {
        bodyLimit: COVERAGE_UPLOAD_LIMITS.maxBytes,
        config: { rateLimit: false, endpoint: endpointById.S05 },
        schema: { response: { 202: endpointById.S05.responses[202].schema } },
      },
      async (request, reply) => {
        const claims = await authenticate(request);
        const repo = await repoOf(request, claims);
        rateLimit('S05', repo);
        if (claims.ref !== `refs/heads/${repo.defaultBranch}`)
          return sendProblem(
            reply,
            'conflict',
            `Coverage is accepted from the default branch (${repo.defaultBranch}) only.`,
          );

        const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        let bytes = raw;
        if (String(request.headers['content-encoding'] ?? '').toLowerCase() === 'gzip') {
          try {
            bytes = await gunzipLimited(raw);
          } catch (e) {
            if (e instanceof RangeError || (e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
              return sendProblem(reply, 'payload_too_large', 'Over 10 MB decompressed.');
            return sendProblem(reply, 'bad_request', 'The body is not valid gzip.');
          }
        }
        let json: unknown;
        try {
          json = JSON.parse(bytes.toString('utf8'));
        } catch {
          return sendProblem(reply, 'bad_request', 'The body is not JSON.');
        }
        const count = (json as { entries?: unknown } | null)?.entries;
        if (Array.isArray(count) && count.length > COVERAGE_UPLOAD_LIMITS.maxEntries)
          return sendProblem(
            reply,
            'payload_too_large',
            `Over ${COVERAGE_UPLOAD_LIMITS.maxEntries} entries.`,
          );
        const parsed = CoverageUploadRequestSchema.safeParse(json);
        if (!parsed.success) {
          const errors: FieldError[] = parsed.error.issues.slice(0, 20).map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          }));
          return sendProblem(reply, 'validation_failed', 'The coverage upload is malformed.', {
            errors,
          });
        }
        if (parsed.data.sha !== claims.sha)
          return sendProblem(
            reply,
            'conflict',
            'sha differs from the commit this workflow ran on.',
          );

        const at = now();
        const uploadId = newCoverageUploadId(at);
        const entries = await withTenant(deps!.db, repo.installationId, (tx) =>
          saveCoverageUpload(
            tx,
            {
              id: uploadId,
              repoId: repo.repoId,
              commitSha: parsed.data.sha,
              runner: parsed.data.runner,
              runId: claims.runId,
              entries: parsed.data.entries,
            },
            at,
          ),
        );
        request.log.info(
          { repoId: repo.repoId, runId: claims.runId, uploadId, entries, bytes: bytes.length },
          'coverage uploaded',
        );
        return reply.code(202).send({ uploadId, entries });
      },
    );
    done();
  });

  app.get(
    '/actions/selected-tests',
    {
      config: { rateLimit: false, endpoint: endpointById.S06 },
      schema: {
        querystring: endpointById.S06.request.query,
        response: { 200: endpointById.S06.responses[200].schema },
      },
    },
    async (request) => {
      const claims = await authenticate(request);
      const { pr, sha } = request.query as { pr: number; sha: string };
      const fromPr =
        claims.ref === `refs/pull/${pr}/merge` || claims.ref === `refs/pull/${pr}/head`;
      if (!fromPr || !claims.eventName.startsWith('pull_request'))
        throw new HttpProblem('not_found', 'This token is not from a run of that pull request.');
      const repo = await repoOf(request, claims);
      rateLimit('S06', repo);
      const decision = await withTenant(deps!.db, repo.installationId, async (tx) => {
        const settings = await actionsSettings(tx, repo.repoId);
        const gate = gateOf(await latestBacktestForDashboard(tx, repo.repoId));
        const analysis =
          settings.enforceTestSelection && gate.eligible
            ? await headAnalysis(tx, repo.repoId, pr, sha)
            : ({ state: 'none' } as const);
        return decideSelection({ enforce: settings.enforceTestSelection, gate, analysis });
      });
      request.log.info(
        {
          repoId: repo.repoId,
          runId: claims.runId,
          pr,
          mode: decision.mode,
          files: decision.files.length,
        },
        'selected tests served',
      );
      return decision;
    },
  );
}
