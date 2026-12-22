// The endpoint registry: one entry per endpoint in Contract.md §5 (E01–E16, S01–S06), in order.
// It drives OpenAPI generation, API route registration, mock validation and contract tests.
import type { z } from 'zod';

import {
  AccuracyResponseSchema,
  ActionsOidcHeadersSchema,
  CoverageUploadAcceptedSchema,
  CoverageUploadRequestSchema,
  CreateDismissalRequestSchema,
  CsrfHeadersSchema,
  DismissalParamsSchema,
  DismissalSchema,
  GraphQuerySchema,
  GraphResponseSchema,
  HealthResponseSchema,
  ListPullRequestsQuerySchema,
  ListReposQuerySchema,
  LoginQuerySchema,
  MeResponseSchema,
  MetricsTextSchema,
  OAuthCallbackQuerySchema,
  OverviewQuerySchema,
  PageSchema,
  PredictionItemParamsSchema,
  PredictionParamsSchema,
  PredictionReportSchema,
  ProblemDetailsSchema,
  PullRequestDetailSchema,
  PullRequestParamsSchema,
  PullRequestSummarySchema,
  ReadinessResponseSchema,
  RepoOverviewSchema,
  RepoParamsSchema,
  RepoSchema,
  RepoSettingsPatchSchema,
  RepoSettingsSchema,
  SelectedTestsQuerySchema,
  SelectedTestsResponseSchema,
  SettingsPatchHeadersSchema,
  WebhookAcceptedSchema,
  WebhookDuplicateSchema,
  WebhookHeadersSchema,
  WebhookPayloadSchema,
  type ErrorCode,
} from './schemas/index.js';

export type AuthMode =
  | 'none'
  | 'session'
  | 'session+csrf'
  | 'admin'
  | 'signature'
  | 'internal'
  /** A GitHub Actions OIDC token (Authorization: Bearer), B11. */
  | 'oidc';
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';
export type Milestone = 'B0' | 'B6' | 'B7' | 'B8' | 'B11';
export type ContentType = 'application/json' | 'application/problem+json' | 'text/plain';

export interface ResponseHeaderDef {
  description: string;
  required?: boolean;
}

export interface ResponseDef {
  description: string;
  /** Absent for bodiless responses (204, 302, 304). */
  schema?: z.ZodType;
  contentType?: ContentType;
  headers?: Record<string, ResponseHeaderDef>;
}

export interface EndpointDef {
  id: string;
  /** OpenAPI-style path. E* are mounted under /api/v1; S* at the API root. */
  path: string;
  method: HttpMethod;
  mount: 'api' | 'root';
  auth: AuthMode;
  operationId: string;
  summary: string;
  description?: string;
  tags: readonly string[];
  priority: 'P0' | 'P1';
  request?: {
    params?: z.ZodType;
    query?: z.ZodType;
    body?: z.ZodType;
    /** Documented in OpenAPI; checked by the handler/auth layer, not by route validation. */
    headers?: z.ZodType;
  };
  /**
   * How query and body validation failures are reported (default 422 validation_failed). A malformed path parameter
   * is always 404 not_found: no such resource can exist.
   */
  invalidRequest?: { status: 400 | 422; code: ErrorCode };
  responses: Record<number, ResponseDef>;
  /** Fixture states in mocks/<id>/<state>.json (Contract.md §15). */
  mockStates: readonly string[];
  /** Backend milestone that implements the endpoint. */
  milestone: Milestone;
}

/** Identity helper that keeps literal types (ids, schemas) for typed handlers and tests. */
export const defineEndpoint = <const T extends EndpointDef>(def: T): T => def;

export const API_PREFIX = '/api/v1';

const problem = (description: string): ResponseDef => ({
  description,
  schema: ProblemDetailsSchema,
  contentType: 'application/problem+json',
});

const json = (
  description: string,
  schema: z.ZodType,
  headers?: Record<string, ResponseHeaderDef>,
): ResponseDef => ({
  description,
  schema,
  contentType: 'application/json',
  ...(headers ? { headers } : {}),
});

const RETRY_AFTER = {
  'Retry-After': { description: 'Seconds to wait before retrying.', required: true },
};

const ETAG = { ETag: { description: 'Entity tag for conditional requests.', required: true } };

/**
 * Errors every dashboard endpoint can return, merged by `dashboard()`. Sign-in (E01/E02, the endpoints without a
 * session) is a full-page navigation: its failures redirect to the login page instead of answering JSON.
 */
function standardErrors(auth: AuthMode, method: HttpMethod): Record<number, ResponseDef> {
  const errors: Record<number, ResponseDef> = {};
  if (method === 'GET' && auth !== 'none')
    errors[304] = { description: 'Not modified (If-None-Match matched the ETag).' };
  if (auth !== 'none') errors[401] = problem('unauthenticated — no or expired session');
  if (auth === 'session+csrf' || auth === 'admin')
    errors[403] = problem('csrf_failed or forbidden');
  if (auth !== 'none') {
    errors[429] = { ...problem('rate_limited — see Retry-After'), headers: RETRY_AFTER };
    errors[500] = problem('internal — unexpected server error');
    errors[503] = {
      ...problem('unavailable — GitHub is down or rate-limits us; see Retry-After'),
      headers: RETRY_AFTER,
    };
  }
  errors[501] = problem('not_implemented — temporary, until the endpoint’s milestone');
  return errors;
}

type DashboardDef = Omit<EndpointDef, 'mount' | 'priority'> & { priority?: 'P0' | 'P1' };

type Dashboard<T extends DashboardDef> = Omit<T, 'priority' | 'responses'> & {
  readonly mount: 'api';
  readonly priority: T['priority'] extends 'P1' ? 'P1' : 'P0';
  readonly responses: T['responses'] & Readonly<Record<number, ResponseDef>>;
};

/** A dashboard endpoint (E*): mounted under /api/v1, P0 unless stated, standard errors merged in. */
const dashboard = <const T extends DashboardDef>(def: T): Dashboard<T> =>
  defineEndpoint({
    priority: 'P0',
    ...def,
    mount: 'api',
    responses: { ...standardErrors(def.auth, def.method), ...def.responses },
  }) as unknown as Dashboard<T>;

export const RepoPageSchema = PageSchema(RepoSchema, 'Repo');
export const PullRequestSummaryPageSchema = PageSchema(
  PullRequestSummarySchema,
  'PullRequestSummary',
);

export const endpoints = [
  // ── Auth (Contract.md §6) ────────────────────────────────────────────────
  dashboard({
    id: 'E01',
    method: 'GET',
    path: '/auth/github/login',
    auth: 'none',
    operationId: 'startGithubLogin',
    summary: 'Start GitHub OAuth',
    tags: ['auth'],
    request: { query: LoginQuerySchema },
    invalidRequest: { status: 400, code: 'bad_request' },
    responses: {
      302: {
        description:
          'Redirect to GitHub’s OAuth consent page; sets a short-lived ahal_oauth_state cookie. On failure: redirect to {WEB_ORIGIN}/login?error=<code> (bad_request, rate_limited, internal).',
        headers: {
          Location: {
            description: 'https://github.com/login/oauth/authorize?…, or the login page.',
            required: true,
          },
          'Set-Cookie': { description: 'ahal_oauth_state (on success)' },
        },
      },
    },
    mockStates: ['default'],
    milestone: 'B7',
  }),
  dashboard({
    id: 'E02',
    method: 'GET',
    path: '/auth/github/callback',
    auth: 'none',
    operationId: 'finishGithubLogin',
    summary: 'Finish OAuth, set session',
    tags: ['auth'],
    request: { query: OAuthCallbackQuerySchema },
    invalidRequest: { status: 400, code: 'bad_request' },
    responses: {
      302: {
        description:
          'Redirect to {WEB_ORIGIN}{returnTo}. On failure: redirect to {WEB_ORIGIN}/login?error=<code> (access_denied if the user cancelled on GitHub, else invalid_oauth_state, bad_request, unavailable, rate_limited or internal).',
        headers: {
          Location: { description: 'Web app URL.', required: true },
          'Set-Cookie': { description: 'ahal_session (on success)' },
        },
      },
    },
    mockStates: ['default'],
    milestone: 'B7',
  }),
  dashboard({
    id: 'E03',
    method: 'POST',
    path: '/auth/logout',
    auth: 'session+csrf',
    operationId: 'logout',
    summary: 'End session',
    tags: ['auth'],
    request: { headers: CsrfHeadersSchema },
    responses: { 204: { description: 'Session cleared.' } },
    mockStates: ['default'],
    milestone: 'B7',
  }),
  // ── Session (§7) ─────────────────────────────────────────────────────────
  dashboard({
    id: 'E04',
    method: 'GET',
    path: '/me',
    auth: 'session',
    operationId: 'getMe',
    summary: 'Current user, installations, CSRF token',
    tags: ['session'],
    responses: { 200: json('Current session.', MeResponseSchema) },
    mockStates: ['default', 'no-installations'],
    milestone: 'B7',
  }),
  // ── Repos (§8) ───────────────────────────────────────────────────────────
  dashboard({
    id: 'E05',
    method: 'GET',
    path: '/repos',
    auth: 'session',
    operationId: 'listRepos',
    summary: 'List visible repos',
    description: 'Sorted by lastActivityAt desc, then fullName.',
    tags: ['repos'],
    request: { query: ListReposQuerySchema },
    responses: { 200: json('A page of repos.', RepoPageSchema), 422: problem('validation_failed') },
    mockStates: ['default', 'empty', 'backfilling', 'low-history', 'backfill-failed'],
    milestone: 'B7',
  }),
  dashboard({
    id: 'E06',
    method: 'GET',
    path: '/repos/{repoId}',
    auth: 'session',
    operationId: 'getRepo',
    summary: 'One repo',
    tags: ['repos'],
    request: { params: RepoParamsSchema },
    responses: { 200: json('The repo.', RepoSchema), 404: problem('not_found') },
    mockStates: ['default'],
    milestone: 'B7',
  }),
  dashboard({
    id: 'E07',
    method: 'GET',
    path: '/repos/{repoId}/overview',
    auth: 'session',
    operationId: 'getRepoOverview',
    summary: 'Repo dashboard metrics',
    tags: ['repos'],
    request: { params: RepoParamsSchema, query: OverviewQuerySchema },
    responses: {
      200: json('Overview metrics.', RepoOverviewSchema),
      404: problem('not_found'),
      422: problem('validation_failed'),
    },
    mockStates: ['default', 'backfilling', 'no-data'],
    milestone: 'B7',
  }),
  // ── Pull requests (§9) ───────────────────────────────────────────────────
  dashboard({
    id: 'E08',
    method: 'GET',
    path: '/repos/{repoId}/prs',
    auth: 'session',
    operationId: 'listPullRequests',
    summary: 'Paginated PR list',
    tags: ['pull-requests'],
    request: { params: RepoParamsSchema, query: ListPullRequestsQuerySchema },
    responses: {
      200: json('A page of PRs with their latest analysis.', PullRequestSummaryPageSchema),
      404: problem('not_found'),
      422: problem('validation_failed'),
    },
    mockStates: ['default', 'empty', 'mixed-status'],
    milestone: 'B7',
  }),
  dashboard({
    id: 'E09',
    method: 'GET',
    path: '/repos/{repoId}/prs/{prNumber}',
    auth: 'session',
    operationId: 'getPullRequest',
    summary: 'One PR with its prediction history',
    tags: ['pull-requests'],
    request: { params: PullRequestParamsSchema },
    responses: {
      200: json('The PR and its predictions, newest first (max 50).', PullRequestDetailSchema),
      404: problem('not_found'),
    },
    mockStates: ['default'],
    milestone: 'B7',
  }),
  // ── Predictions (§10) ────────────────────────────────────────────────────
  dashboard({
    id: 'E10',
    method: 'GET',
    path: '/predictions/{predictionId}',
    auth: 'session',
    operationId: 'getPrediction',
    summary: 'Full prediction report',
    description:
      'Predictions are immutable: the same ID always returns the same report, except commentUrl (set once the PR comment is posted) and items[].dismissed (the caller’s own dismissals).',
    tags: ['predictions'],
    request: { params: PredictionParamsSchema },
    responses: {
      200: json('The report.', PredictionReportSchema, ETAG),
      404: problem('not_found'),
    },
    mockStates: [
      'high',
      'medium',
      'low',
      'partial',
      'over-budget',
      'low-history',
      'with-summary',
      'zero-unresolved',
    ],
    milestone: 'B7',
  }),
  dashboard({
    id: 'E11',
    method: 'GET',
    path: '/predictions/{predictionId}/graph',
    auth: 'session',
    operationId: 'getPredictionGraph',
    summary: 'Blast-radius graph for Cytoscape',
    description: 'Edges point from dependent to dependency (caller → callee).',
    tags: ['predictions'],
    priority: 'P1',
    request: { params: PredictionParamsSchema, query: GraphQuerySchema },
    responses: {
      200: json('Nodes and edges.', GraphResponseSchema, ETAG),
      404: problem('not_found'),
      422: problem('validation_failed — bad depth, source or limit'),
    },
    mockStates: ['small', 'large', 'truncated'],
    milestone: 'B7',
  }),
  // ── Feedback (§11) ───────────────────────────────────────────────────────
  dashboard({
    id: 'E12',
    method: 'POST',
    path: '/predictions/{predictionId}/items/{itemId}/dismissals',
    auth: 'session+csrf',
    operationId: 'createDismissal',
    summary: 'Mark an item as wrong',
    tags: ['feedback'],
    request: {
      params: PredictionItemParamsSchema,
      body: CreateDismissalRequestSchema,
      headers: CsrfHeadersSchema,
    },
    responses: {
      201: json('The dismissal record.', DismissalSchema),
      404: problem('not_found'),
      409: problem('conflict — already dismissed by this user; includes existingDismissalId'),
      422: problem('validation_failed'),
    },
    mockStates: ['created', 'conflict'],
    milestone: 'B8',
  }),
  dashboard({
    id: 'E13',
    method: 'DELETE',
    path: '/dismissals/{dismissalId}',
    auth: 'session+csrf',
    operationId: 'deleteDismissal',
    summary: 'Undo a dismissal (24 h)',
    tags: ['feedback'],
    priority: 'P1',
    request: { params: DismissalParamsSchema, headers: CsrfHeadersSchema },
    responses: {
      204: { description: 'Dismissal removed.' },
      403: problem('forbidden (not the author) or csrf_failed'),
      404: problem('not_found'),
      410: problem('undo_window_expired'),
    },
    mockStates: ['default'],
    milestone: 'B8',
  }),
  // ── Accuracy (§12) ───────────────────────────────────────────────────────
  dashboard({
    id: 'E14',
    method: 'GET',
    path: '/repos/{repoId}/accuracy',
    auth: 'session',
    operationId: 'getRepoAccuracy',
    summary: 'Backtest vs baselines, live trends',
    tags: ['accuracy'],
    priority: 'P1',
    request: { params: RepoParamsSchema },
    responses: {
      200: json('Accuracy and gates.', AccuracyResponseSchema),
      404: problem('not_found'),
    },
    mockStates: ['default', 'no-backtest', 'not-eligible'],
    milestone: 'B7',
  }),
  // ── Settings (§13) ───────────────────────────────────────────────────────
  dashboard({
    id: 'E15',
    method: 'GET',
    path: '/repos/{repoId}/settings',
    auth: 'session',
    operationId: 'getRepoSettings',
    summary: 'Read repo settings',
    tags: ['settings'],
    request: { params: RepoParamsSchema },
    responses: {
      200: json('Current settings.', RepoSettingsSchema, ETAG),
      404: problem('not_found'),
    },
    mockStates: ['default', 'non-admin'],
    milestone: 'B7',
  }),
  dashboard({
    id: 'E16',
    method: 'PATCH',
    path: '/repos/{repoId}/settings',
    auth: 'admin',
    operationId: 'updateRepoSettings',
    summary: 'Update repo settings',
    description:
      'Partial update. Send If-Match with the ETag from E15. Every change is audit-logged.',
    tags: ['settings'],
    request: {
      params: RepoParamsSchema,
      body: RepoSettingsPatchSchema,
      headers: SettingsPatchHeadersSchema,
    },
    responses: {
      200: json('Updated settings (new ETag).', RepoSettingsSchema, ETAG),
      403: problem('forbidden (not repo admin/maintain) or csrf_failed'),
      404: problem('not_found'),
      409: problem('gate_not_met — enforced test selection before the gate passes'),
      412: problem('precondition_failed — If-Match does not match'),
      422: problem('validation_failed — unknown, read-only or out-of-range fields'),
    },
    mockStates: ['default', 'gate-not-met'],
    milestone: 'B7',
  }),
  // ── System endpoints (§14), mounted at the API root ──────────────────────
  defineEndpoint({
    id: 'S01',
    method: 'POST',
    path: '/webhooks/github',
    mount: 'root',
    auth: 'signature',
    operationId: 'githubWebhook',
    summary: 'GitHub App webhooks',
    description:
      'HMAC-SHA256 signature over the raw body. Responds within 2 s; all work happens in the worker.',
    tags: ['system'],
    priority: 'P0',
    request: { headers: WebhookHeadersSchema, body: WebhookPayloadSchema },
    responses: {
      200: json('Already processed (duplicate delivery).', WebhookDuplicateSchema),
      202: json('Accepted and queued.', WebhookAcceptedSchema),
      204: { description: 'Valid signature, event ignored.' },
      400: problem(
        'bad_request — missing X-GitHub-Event / X-GitHub-Delivery or a body that is not JSON',
      ),
      401: problem('invalid_signature'),
      503: {
        ...problem(
          "unavailable — the queue is down; the delivery is redelivered by AHAL's sweep or by hand",
        ),
        headers: RETRY_AFTER,
      },
    },
    mockStates: [],
    milestone: 'B6',
  }),
  defineEndpoint({
    id: 'S02',
    method: 'GET',
    path: '/healthz',
    mount: 'root',
    auth: 'none',
    operationId: 'healthz',
    summary: 'Liveness',
    tags: ['system'],
    priority: 'P0',
    responses: { 200: json('Process is up.', HealthResponseSchema) },
    mockStates: [],
    milestone: 'B0',
  }),
  defineEndpoint({
    id: 'S03',
    method: 'GET',
    path: '/readyz',
    mount: 'root',
    auth: 'none',
    operationId: 'readyz',
    summary: 'Readiness',
    tags: ['system'],
    priority: 'P0',
    responses: {
      200: json('All dependencies are reachable.', ReadinessResponseSchema),
      503: json(
        'A dependency is down; the failing check is marked "fail".',
        ReadinessResponseSchema,
        RETRY_AFTER,
      ),
    },
    mockStates: [],
    milestone: 'B0',
  }),
  defineEndpoint({
    id: 'S04',
    method: 'GET',
    path: '/metrics',
    mount: 'root',
    auth: 'internal',
    operationId: 'metrics',
    summary: 'Prometheus metrics',
    description: 'Private network (or Authorization: Bearer <METRICS_TOKEN>) only; 404 otherwise.',
    tags: ['system'],
    priority: 'P0',
    responses: {
      200: {
        description: 'Prometheus text format.',
        schema: MetricsTextSchema,
        contentType: 'text/plain',
      },
      404: { description: 'Not reachable from the public internet.' },
    },
    mockStates: [],
    milestone: 'B0',
  }),
  defineEndpoint({
    id: 'S05',
    method: 'POST',
    path: '/actions/coverage',
    mount: 'root',
    auth: 'oidc',
    operationId: 'uploadCoverage',
    summary: 'Upload per-test line coverage (GitHub Action)',
    description:
      'Sent by the AHAL coverage-recorder Action on the default branch. Authorization: Bearer <GitHub Actions OIDC token> with audience `ahal`; the token names the repository. Paths and line numbers only, never source. Body may be gzip-compressed; 10 MB decompressed and 200 000 entries at most.',
    tags: ['actions'],
    priority: 'P1',
    request: { headers: ActionsOidcHeadersSchema, body: CoverageUploadRequestSchema },
    responses: {
      202: json(
        'Stored; used by the next analysis whose base descends from `sha`.',
        CoverageUploadAcceptedSchema,
      ),
      400: problem('bad_request — not JSON, not valid gzip, or over 10 MB (raw or decompressed)'),
      401: problem('unauthenticated — missing, invalid or expired OIDC token, or wrong audience'),
      404: problem('not_found — the token’s repository is not installed or not enabled'),
      409: problem(
        'conflict — `sha` differs from the token’s `sha`, or the run is not on the default branch',
      ),
      422: problem('validation_failed — malformed entries or paths, or over 200 000 entries'),
      429: problem('rate_limited — see Retry-After'),
      500: problem('internal — unexpected server error'),
    },
    mockStates: [],
    milestone: 'B11',
  }),
  defineEndpoint({
    id: 'S06',
    method: 'GET',
    path: '/actions/selected-tests',
    mount: 'root',
    auth: 'oidc',
    operationId: 'selectedTests',
    summary: 'Tests to run for a PR head (GitHub Action)',
    description:
      'Called by the AHAL select-tests Action on `pull_request`. The OIDC token must be from that repository and that PR (`ref` refs/pull/<pr>/merge). `selected` only when the repo enforces test selection, its gate holds and a complete prediction exists for `sha`; otherwise `all` with a reason, or `pending` while the analysis runs.',
    tags: ['actions'],
    priority: 'P1',
    request: { headers: ActionsOidcHeadersSchema, query: SelectedTestsQuerySchema },
    responses: {
      200: json('What to run.', SelectedTestsResponseSchema),
      401: problem('unauthenticated — missing, invalid or expired OIDC token, or wrong audience'),
      404: problem(
        'not_found — repository not installed or enabled, or the token is not from this PR',
      ),
      422: problem('validation_failed — bad `pr` or `sha`'),
      429: problem('rate_limited — see Retry-After'),
      500: problem('internal — unexpected server error'),
    },
    mockStates: [],
    milestone: 'B11',
  }),
] as const satisfies readonly EndpointDef[];

export type Endpoint = (typeof endpoints)[number];
export type EndpointId = Endpoint['id'];

export const endpointById = Object.fromEntries(endpoints.map((e) => [e.id, e])) as {
  [K in EndpointId]: Extract<Endpoint, { id: K }>;
};

export const ENDPOINT_IDS: EndpointId[] = endpoints.map((e) => e.id);

/** Full path as served, e.g. `/api/v1/repos/{repoId}` or `/healthz`. */
export const fullPath = (e: EndpointDef): string =>
  e.mount === 'api' ? `${API_PREFIX}${e.path}` : e.path;

/** Fastify-style path, e.g. `/api/v1/repos/:repoId`. */
export const fastifyPath = (e: EndpointDef): string => fullPath(e).replace(/\{(\w+)\}/g, ':$1');

/** Status codes for which `mocks/errors/<status>.json` exists. */
export const ERROR_MOCK_STATUSES = [401, 403, 404, 422, 429, 500, 501] as const;
