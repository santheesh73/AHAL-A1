# AHAL AI — API Contract (v1)

> **Status:** Draft v1.7.0 · 2026-12-22
> **Location:** `shared/contracts/Contract.md`
> **Owner:** Claude Code (`backend/`). **Consumer:** Claude Code frontend sessions (`frontend/`).
> **Source of truth:** Zod schemas in `shared/contracts/src/schemas`. This document describes them; `openapi.yaml` is generated from them. If this file and the schemas disagree, the schemas win and this file must be updated in the same PR.
> **Scope:** Stage 1 (Predict) per PRD v1.0. All example values are illustrative mock data.

---

## Contents

1. [Conventions](#1-conventions)
2. [Authentication and security](#2-authentication-and-security)
3. [Errors](#3-errors)
4. [Shared types](#4-shared-types)
5. [Endpoint index](#5-endpoint-index)
6. [Auth endpoints](#6-auth-endpoints)
7. [Session](#7-session)
8. [Repos](#8-repos)
9. [Pull requests](#9-pull-requests)
10. [Predictions](#10-predictions)
11. [Feedback (dismissals)](#11-feedback-dismissals)
12. [Accuracy](#12-accuracy)
13. [Settings](#13-settings)
14. [System endpoints (backend only)](#14-system-endpoints-backend-only)
15. [Mocks and endpoint status](#15-mocks-and-endpoint-status)
16. [Change process](#16-change-process)

---

## 1. Conventions

| Topic | Rule |
| --- | --- |
| Base URL | `https://api.ahal.dev/api/v1` (production) · `https://api.staging.ahal.dev/api/v1` · `http://localhost:4000/api/v1` |
| Format | JSON (`application/json; charset=utf-8`) for requests and responses. Errors use `application/problem+json`. |
| Field naming | `camelCase` in JSON. Enum values are `snake_case` strings, except `ImpactSource` values (`STATIC`, `HISTORY`, `BOTH`) and `Resolution` values, which are uppercase to match the PRD. |
| IDs | Opaque strings with a type prefix + ULID, e.g. `repo_01JD8Y6Q3W...`. Clients must not parse them. Prefixes: `usr_`, `inst_`, `repo_`, `pr_`, `pred_`, `item_`, `dis_`, `bt_`, `cov_`. |
| Timestamps | ISO 8601 in UTC with `Z`, e.g. `2026-11-29T10:15:30Z`. Week buckets use `weekStart` as a date `YYYY-MM-DD` (Monday). |
| Rates | Fractions from `0` to `1` (e.g. `0.18` = 18%). Scores are integers `0`–`100`. |
| Nullability | A field that can be unknown is present and `null`; fields are never silently omitted unless marked optional (`?`). |
| Pagination | Cursor-based. Query `cursor` (opaque) and `limit` (default `25`, max `100`). Response `{ "data": [...], "nextCursor": string \| null }`. |
| Request ID | Every response carries `X-Request-Id`. Clients may send their own `X-Request-Id` (UUID) to correlate logs. |
| Caching | `GET` responses send `ETag` and `Cache-Control: private, no-cache`; clients may send `If-None-Match` and receive `304` with no body. Responses depend on the caller (permissions, dismissals), so they are never shared between sessions. |
| Rate limits | 600 requests/min per user session. Tighter: each `POST`, `PATCH` and `DELETE` endpoint 60/min per session, and each sign-in endpoint (E01, E02) 20/min per IP. Headers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`. Exceeding returns `429`. |
| CORS | Allowed origin is the web app origin only; `credentials: include` is required. |
| Versioning | Path-versioned (`/api/v1`). Additive changes (new optional fields, new endpoints, new enum values marked in the changelog) are non-breaking. Clients must ignore unknown fields. |

---

## 2. Authentication and security

**Login.** GitHub OAuth through the AHAL GitHub App (user-to-server). After the callback, the API sets the session cookie.

| Item | Value |
| --- | --- |
| Session cookie | `ahal_session` · `HttpOnly` · `Secure` · `SameSite=Lax` · 14-day sliding expiry |
| CSRF | Every `POST`, `PATCH` and `DELETE` must send header `X-CSRF-Token` equal to `csrfToken` from `GET /me`. Missing or wrong → `403 csrf_failed`. So does an `Origin` header that is not the web app's origin (browsers send it by themselves). |
| Authorisation | A user can see a repo only if the AHAL App is installed on it **and** the user has at least read access to it on GitHub. Permissions are cached for 5 minutes. |
| Admin actions | `PATCH /repos/{repoId}/settings` requires GitHub `admin` or `maintain` permission on the repo. |
| Unauthenticated | Every endpoint except `/auth/*` and the system endpoints returns `401 unauthenticated` without a valid session. A session also ends (→ `401`) when the user revokes the App's authorisation on GitHub or GitHub refuses to refresh the user's token. |
| GitHub Actions | S05 and S06 take no session: `Authorization: Bearer <GitHub Actions OIDC token>` (RS256, issuer `https://token.actions.githubusercontent.com`, audience `ahal`). The token's `repository_id` names the repo, which must be installed and enabled; otherwise `404`. The workflow needs `permissions: id-token: write`. Tokens are never logged. |
| Check order | Authentication (`401`) and CSRF (`403 csrf_failed`) are checked before request validation (`404` for a malformed ID in the path, `422`) and authorisation (`404` / `403 forbidden`). |

---

## 3. Errors

All errors follow RFC 9457 (Problem Details).

```json
{
  "type": "https://docs.ahal.dev/errors/validation_failed",
  "title": "Request validation failed",
  "status": 422,
  "code": "validation_failed",
  "detail": "commentThreshold must be between 0 and 100",
  "instance": "/api/v1/repos/repo_01JD8Y6Q3W/settings",
  "requestId": "6f1c2a9e-2b8f-4c1e-9d0a-3c5b7e8f1a20",
  "errors": [
    { "path": "commentThreshold", "message": "Must be between 0 and 100" }
  ]
}
```

| HTTP | `code` | When |
| --- | --- | --- |
| 400 | `bad_request` | Malformed JSON; on E01 and E02 also bad query parameters (shown on the login page, §6) |
| 400 | `invalid_oauth_state` | OAuth callback `state` missing or mismatched (shown on the login page, §6) |
| 401 | `unauthenticated` | No or expired session |
| 401 | `invalid_signature` | Webhook signature check failed (system endpoint only) |
| 403 | `forbidden` | User lacks access to the resource |
| 403 | `csrf_failed` | Missing or wrong `X-CSRF-Token` |
| 404 | `not_found` | Resource doesn't exist, its ID in the path is malformed, **or** the user can't see it (never reveal existence) |
| 409 | `conflict` | State conflict, e.g. duplicate dismissal |
| 409 | `gate_not_met` | Enabling enforced test selection before the repo passes its gate |
| 410 | `undo_window_expired` | Dismissal undo after 24 hours |
| 412 | `precondition_failed` | `If-Match` ETag doesn't match the current settings |
| 422 | `validation_failed` | Body or query parameters fail schema validation; `errors[]` lists each field |
| 429 | `rate_limited` | Rate limit exceeded; see `Retry-After` |
| 500 | `internal` | Unexpected server error |
| 501 | `not_implemented` | Temporary; returned by routes not yet implemented (until their milestone). `detail` names the milestone, e.g. `Planned for milestone B7`. |
| 503 | `unavailable` | Dependency down or maintenance. Sent with `Retry-After` (seconds); while GitHub rate-limits AHAL, the time until that limit resets |

The web app must show `detail` to users only for `4xx` responses; for `5xx`, it shows a generic message with the `requestId`.

---

## 4. Shared types

TypeScript notation, generated from the Zod schemas.

### 4.1 Enums

```ts
type RepoTier       = 'full' | 'standard' | 'low_history';      // ≥2,000 / 500–2,000 / <500 commits
type BackfillStatus = 'pending' | 'running' | 'completed' | 'failed';
type RiskBand       = 'low' | 'medium' | 'high';                 // default bands: <30 / 30–65 / >65
type RiskTermName   = 'fan_in' | 'depth' | 'public_surface' | 'test_gap'
                    | 'history' | 'uncertainty' | 'size';
type ImpactSource   = 'STATIC' | 'HISTORY' | 'BOTH';
type Resolution     = 'SEMANTIC' | 'SYNTACTIC' | 'UNRESOLVED';
type ItemKind       = 'function' | 'method' | 'class' | 'export' | 'route'
                    | 'component' | 'job' | 'file';
type EdgeKind       = 'call' | 'import' | 'route' | 'render' | 'cochange';
type UnresolvedReason = 'dynamic_import' | 'eval' | 'computed_call'
                      | 'untyped_any' | 'parse_timeout' | 'unsupported_syntax';
type AnalysisStatus = 'queued' | 'running' | 'completed' | 'partial'
                    | 'over_budget' | 'failed';
type PrState        = 'open' | 'merged' | 'closed';
type DismissalReason = 'dynamic_dispatch' | 'test_only' | 'generated_code'
                     | 'not_relevant' | 'other';
type RepoMode       = 'advisory' | 'required_high';
type BaselineMethod = 'ahal' | 'changed_files' | 'directory' | 'cochange' | 'static';
type Window         = '7d' | '30d' | '90d';
```

### 4.2 Core objects

```ts
type User = {
  id: string;               // usr_
  githubLogin: string;
  name: string | null;
  avatarUrl: string;
};

type Installation = {
  id: string;               // inst_
  accountLogin: string;
  accountType: 'organization' | 'user';
  repoCount: number;
};

type Repo = {
  id: string;               // repo_
  installationId: string;   // inst_
  githubRepoId: number;
  fullName: string;         // "acme/web"
  defaultBranch: string;
  private: boolean;
  tier: RepoTier;
  backfill: {
    status: BackfillStatus;
    progress: number;       // 0–1
    startedAt: string | null;
    completedAt: string | null;
    error: string | null;
  };
  lastActivityAt: string | null;
  permissions: { canAdmin: boolean };
};

type SymbolRef = {
  symbol: string;           // fully qualified, e.g. "src/billing/invoice.ts#calculateTotal"
  file: string;
  line: number;
  url: string;              // GitHub blob URL pinned to the head SHA, with #L anchor
};

type Evidence = {
  edgeKind: EdgeKind;
  resolution: Resolution | null;   // null for edgeKind 'cochange' (observed in history, not resolved)
  from: SymbolRef;
  to: SymbolRef;
  cochange?: { support: number; confidence: number };   // only when edgeKind = 'cochange'
};
// For edgeKind 'cochange', `from` and `to` point at file level (line = 1).

type RiskTerm = {
  name: RiskTermName;
  rawValue: number;         // e.g. fan_in = 42 dependents
  normalized: number;       // 0–1
  contribution: number;     // points added to the 0–100 score
  explanation: string;      // e.g. "42 symbols depend on the changed code"
};

type Risk = {
  score: number;            // 0–100
  band: RiskBand;
  calibrated: boolean;      // false until a published calibration exists
  weightsVersion: string;   // e.g. "v0-handset" | "pooled-2026-12-07"
  terms: RiskTerm[];        // always all 7 terms, sorted by contribution desc
};

type AffectedItem = {
  id: string;               // item_
  rank: number;             // 1 = highest risk contribution
  kind: ItemKind;
  ref: SymbolRef;
  depth: number;            // 0 = changed symbol itself, max 6
  source: ImpactSource;
  isChanged: boolean;
  isPublicSurface: boolean;
  evidence: Evidence[];     // path from a changed symbol to this item
  dismissed: { dismissalId: string; reason: DismissalReason } | null;  // current user's dismissal
};

type TestSelection = {
  selected: { testId: string; file: string; name: string | null; via: 'static' | 'coverage' | 'both' }[];
  selectedCount: number;
  totalTestFiles: number;
  command: string;          // e.g. "pnpm vitest run src/billing/__tests__/invoice.test.ts ..."
  runner: 'jest' | 'vitest' | 'unknown';
  estMinutesSaved: number | null;   // null without CI test durations (below)
  narrowedFrom: 'nx' | 'turborepo' | null;
};

type TestGap = { ref: SymbolRef; kind: ItemKind };
// TestSelection.estMinutesSaved: the summed median durations of the test files NOT selected, from JUnit reports of
// default-branch CI runs completed before the PR's base commit (latest 20 runs). null when under 80% of the test
// files at head have a duration (an estimate, not a guess), or when no such CI data exists.

type Unresolved = {
  count: number;
  byReason: Record<UnresolvedReason, number>;
  samples: { ref: SymbolRef; reason: UnresolvedReason }[];   // up to 20
};

type AnalysisSummary = {
  status: AnalysisStatus;
  predictionId: string | null;       // null while queued/running or if failed
  score: number | null;
  band: RiskBand | null;
  calibrated: boolean | null;
  itemsTotal: number | null;
  testsSelected: number | null;
  testGaps: number | null;
  unresolved: number | null;
  startedAt: string | null;
  completedAt: string | null;
};

type PullRequestSummary = {
  id: string;               // pr_
  number: number;
  title: string;
  url: string;
  author: { login: string; avatarUrl: string };
  state: PrState;
  baseRef: string;
  headSha: string;
  updatedAt: string;
  mergedAt: string | null;
  latestAnalysis: AnalysisSummary | null;   // null if never analysed
};

type Page<T> = { data: T[]; nextCursor: string | null };
```

---

## 5. Endpoint index

All paths are relative to `/api/v1`. **Auth:** `none`, `session`, `session+csrf`, `admin` (= session + csrf + repo admin/maintain), `signature` (webhook), `internal` (private network only).

| # | Method | Path | Auth | Purpose | Priority |
| --- | --- | --- | --- | --- | --- |
| E01 | GET | `/auth/github/login` | none | Start GitHub OAuth | P0 |
| E02 | GET | `/auth/github/callback` | none | Finish OAuth, set session | P0 |
| E03 | POST | `/auth/logout` | session+csrf | End session | P0 |
| E04 | GET | `/me` | session | Current user, installations, CSRF token | P0 |
| E05 | GET | `/repos` | session | List visible repos | P0 |
| E06 | GET | `/repos/{repoId}` | session | One repo | P0 |
| E07 | GET | `/repos/{repoId}/overview` | session | Repo dashboard metrics | P0 |
| E08 | GET | `/repos/{repoId}/prs` | session | Paginated PR list | P0 |
| E09 | GET | `/repos/{repoId}/prs/{prNumber}` | session | One PR with its prediction history | P0 |
| E10 | GET | `/predictions/{predictionId}` | session | Full prediction report | P0 |
| E11 | GET | `/predictions/{predictionId}/graph` | session | Blast-radius graph for Cytoscape | P1 |
| E12 | POST | `/predictions/{predictionId}/items/{itemId}/dismissals` | session+csrf | Mark an item as wrong | P0 |
| E13 | DELETE | `/dismissals/{dismissalId}` | session+csrf | Undo a dismissal (24 h) | P1 |
| E14 | GET | `/repos/{repoId}/accuracy` | session | Backtest vs baselines, live trends | P1 |
| E15 | GET | `/repos/{repoId}/settings` | session | Read repo settings | P0 |
| E16 | PATCH | `/repos/{repoId}/settings` | admin | Update repo settings | P0 |
| S01 | POST | `/webhooks/github` | signature | GitHub App webhooks | P0 |
| S02 | GET | `/healthz` | none | Liveness | P0 |
| S03 | GET | `/readyz` | none | Readiness | P0 |
| S04 | GET | `/metrics` | internal | Prometheus metrics | P0 |
| S05 | POST | `/actions/coverage` | oidc | Upload per-test line coverage (GitHub Action) | P1 |
| S06 | GET | `/actions/selected-tests` | oidc | Tests to run for a PR head (GitHub Action) | P1 |

System endpoints S01–S06 live at the API root (`/webhooks/github`, `/healthz`, `/actions/…`), **not** under `/api/v1`.

---

## 6. Auth endpoints

### E01 · `GET /auth/github/login`

Redirects the browser to GitHub's OAuth consent page.

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `returnTo` | string | no | Relative path on the web app to return to after login. Default `/repos`. Absolute URLs are rejected. |

**Responses**
- `302` → `Location: https://github.com/login/oauth/authorize?...` and a short-lived `ahal_oauth_state` cookie.
- `302` → `Location: {WEB_ORIGIN}/login?error=<code>` on failure: `bad_request` (`returnTo` is not a relative path), `rate_limited` or `internal`.

Sign-in is a full-page navigation, so E01 and E02 never answer a failure with JSON. The web app reads `error` on `/login`. The one exception is the temporary `501 not_implemented`, when sign-in is not configured on the server.

### E02 · `GET /auth/github/callback`

Called by GitHub. Exchanges `code`, creates or updates the user, sets `ahal_session`.

| Query | Type | Required |
| --- | --- | --- |
| `code` | string | yes |
| `state` | string | yes |

**Responses**
- `302` → `Location: {WEB_ORIGIN}{returnTo}`
- `302` → `Location: {WEB_ORIGIN}/login?error=access_denied` if the user cancelled on GitHub
- `302` → `Location: {WEB_ORIGIN}/login?error=<code>` on any other failure: `invalid_oauth_state` (state missing or mismatched), `bad_request` (GitHub refused the login, or bad query parameters), `unavailable` (GitHub is down or rate-limits AHAL), `rate_limited` or `internal`

### E03 · `POST /auth/logout`

No body. Clears the session.

**Responses:** `204` · `401 unauthenticated` · `403 csrf_failed`

---

## 7. Session

### E04 · `GET /me`

**200**

```json
{
  "user": {
    "id": "usr_01JD8Y2M4K7Q",
    "githubLogin": "shreekumar-b",
    "name": "Shreekumar B",
    "avatarUrl": "https://avatars.githubusercontent.com/u/1234567"
  },
  "installations": [
    { "id": "inst_01JD8Y3A1B2C", "accountLogin": "team-ragnarok", "accountType": "organization", "repoCount": 3 }
  ],
  "csrfToken": "c1f4b7e2a9d84d6f8e2b5a7c3d9e1f20"
}
```

**Errors:** `401 unauthenticated`

The web app calls this on load; a `401` sends the user to `/login`.

---

## 8. Repos

### E05 · `GET /repos`

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `installationId` | string | — | Filter to one installation |
| `q` | string | — | Case-insensitive match on `fullName` |
| `cursor` | string | — | |
| `limit` | int | 25 | Max 100 |

Sorted by `lastActivityAt` desc, then `fullName`.

**200** `Page<Repo>`

```json
{
  "data": [
    {
      "id": "repo_01JD8Y6Q3W",
      "installationId": "inst_01JD8Y3A1B2C",
      "githubRepoId": 812345678,
      "fullName": "team-ragnarok/storefront",
      "defaultBranch": "main",
      "private": true,
      "tier": "full",
      "backfill": { "status": "completed", "progress": 1, "startedAt": "2026-11-20T08:00:00Z", "completedAt": "2026-11-20T08:11:42Z", "error": null },
      "lastActivityAt": "2026-11-29T09:42:10Z",
      "permissions": { "canAdmin": true }
    }
  ],
  "nextCursor": null
}
```

An empty `data` with no installations means the user should be shown the "Install the GitHub App" state.

### E06 · `GET /repos/{repoId}`

**200** `Repo` · **404** `not_found`

### E07 · `GET /repos/{repoId}/overview`

| Query | Type | Default |
| --- | --- | --- |
| `window` | `Window` | `30d` |

**200**

```json
{
  "repoId": "repo_01JD8Y6Q3W",
  "window": "30d",
  "generatedAt": "2026-11-29T10:00:00Z",
  "predictions": {
    "total": 214,
    "byBand": { "low": 151, "medium": 47, "high": 16 }
  },
  "dismissalRate": 0.18,
  "unresolvedRate": 0.09,
  "ciMinutesSaved": { "total": 1840, "percentVsRunAll": 0.34, "enforced": false },
  "accuracy": {
    "recallAt25": 0.64,
    "calibrated": false,
    "backtestRunId": "bt_01JD9A0F7H"
  },
  "riskTrend": [
    { "weekStart": "2026-11-02", "low": 34, "medium": 11, "high": 3 },
    { "weekStart": "2026-11-09", "low": 39, "medium": 12, "high": 5 },
    { "weekStart": "2026-11-16", "low": 41, "medium": 13, "high": 4 },
    { "weekStart": "2026-11-23", "low": 37, "medium": 11, "high": 4 }
  ]
}
```

| Field | Null when |
| --- | --- |
| `dismissalRate` | fewer than 20 shown items in the window |
| `ciMinutesSaved` | no CI run of the repo ingested yet. When `enforced` is `false`, minutes are an **estimate** (what selection would have saved): `total` sums the window's predictions' `tests.estMinutesSaved` (rounded to 0.1); `percentVsRunAll` is `total` ÷ (full-suite minutes × predictions), capped at 1, where full-suite minutes are the sum of each test file's median duration in recent default-branch CI. |
| `accuracy.recallAt25` | no completed backtest for this repo |

While `backfill.status` is not `completed`, counts may be partial; the UI shows the backfilling state.

---

## 9. Pull requests

### E08 · `GET /repos/{repoId}/prs`

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `state` | `PrState` \| `all` | `open` | |
| `band` | comma list of `RiskBand` | — | e.g. `band=medium,high` |
| `status` | comma list of `AnalysisStatus` | — | |
| `q` | string | — | Matches title, number, author login |
| `sort` | `updated` \| `risk` | `updated` | `risk` sorts by latest score desc, nulls last |
| `cursor` | string | — | |
| `limit` | int | 25 | Max 100 |

**200** `Page<PullRequestSummary>`

```json
{
  "data": [
    {
      "id": "pr_01JDA1K2M3",
      "number": 482,
      "title": "Refactor price rounding in invoice util",
      "url": "https://github.com/team-ragnarok/storefront/pull/482",
      "author": { "login": "riya-dev", "avatarUrl": "https://avatars.githubusercontent.com/u/7654321" },
      "state": "open",
      "baseRef": "main",
      "headSha": "9f2c4e1a7b3d5f6e8a0c2b4d6f8e0a1c3e5b7d9f",
      "updatedAt": "2026-11-29T09:40:02Z",
      "mergedAt": null,
      "latestAnalysis": {
        "status": "completed",
        "predictionId": "pred_01JDA1P9Q8",
        "score": 72,
        "band": "high",
        "calibrated": false,
        "itemsTotal": 38,
        "testsSelected": 14,
        "testGaps": 2,
        "unresolved": 3,
        "startedAt": "2026-11-29T09:40:05Z",
        "completedAt": "2026-11-29T09:40:41Z"
      }
    }
  ],
  "nextCursor": "eyJ1IjoiMjAyNi0xMS0yOVQwOTo0MDowMloiLCJpIjoicHJfMDFKREExSzJNMyJ9"
}
```

### E09 · `GET /repos/{repoId}/prs/{prNumber}`

`prNumber` is the GitHub PR number (integer).

**200**

```json
{
  "pullRequest": { "...": "PullRequestSummary (as above)" },
  "predictions": [
    { "predictionId": "pred_01JDA1P9Q8", "headSha": "9f2c4e1a…", "score": 72, "band": "high", "calibrated": false, "status": "completed", "createdAt": "2026-11-29T09:40:41Z" },
    { "predictionId": "pred_01JDA0Z1X2", "headSha": "1b3d5f7a…", "score": 58, "band": "medium", "calibrated": false, "status": "completed", "createdAt": "2026-11-28T16:12:09Z" }
  ]
}
```

`predictions` is newest first, one per analysed push, max 50. Show `"uncalibrated"` next to a score whenever its `calibrated` is `false`.

**Errors:** `404 not_found`

---

## 10. Predictions

### E10 · `GET /predictions/{predictionId}`

The full report. This is what the PR comment summarises; the prediction page renders it in full. Predictions are **immutable**: the same ID always returns the same report, except `items[].dismissed`, which reflects the caller's own dismissals, and `commentUrl`, which is set once the PR comment is posted (shortly after the report is ready). The `ETag` therefore changes after the caller's E12 or E13 and when the comment link changes; revalidate with `If-None-Match` (`304` while nothing changed).

**200** `PredictionReport`

```ts
type PredictionReport = {
  id: string;                   // pred_
  repoId: string;
  prId: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
  inputHash: string;            // sha256 of (graph snapshot, diff, weights version)
  status: 'completed' | 'partial' | 'over_budget';
  tier: RepoTier;
  createdAt: string;
  durationMs: number;
  risk: Risk;
  summary: { text: string; verified: true } | null;   // optional LLM summary; null when off
  items: AffectedItem[];        // ranked, max 50 (full set via E11)
  itemsTotal: number;
  tests: TestSelection;
  testGaps: TestGap[];
  unresolved: Unresolved;
  warnings: {
    code: 'parse_timeout' | 'high_unresolved' | 'over_budget' | 'low_history' | 'coverage_stale';
    message: string;
  }[];
  checkRunUrl: string | null;
  commentUrl: string | null;    // AHAL's one comment on the PR; null = no comment link (says nothing about the risk)
};
```

**Example**

```json
{
  "id": "pred_01JDA1P9Q8",
  "repoId": "repo_01JD8Y6Q3W",
  "prId": "pr_01JDA1K2M3",
  "prNumber": 482,
  "baseSha": "4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2c",
  "headSha": "9f2c4e1a7b3d5f6e8a0c2b4d6f8e0a1c3e5b7d9f",
  "inputHash": "sha256:2b7e9f4c…",
  "status": "completed",
  "tier": "full",
  "createdAt": "2026-11-29T09:40:41Z",
  "durationMs": 36120,
  "risk": {
    "score": 72,
    "band": "high",
    "calibrated": false,
    "weightsVersion": "v0-handset",
    "terms": [
      { "name": "public_surface", "rawValue": 3, "normalized": 0.75, "contribution": 21, "explanation": "Reaches 3 HTTP routes" },
      { "name": "test_gap", "rawValue": 0.4, "normalized": 0.4, "contribution": 14, "explanation": "2 of 5 changed symbols have no test" },
      { "name": "fan_in", "rawValue": 42, "normalized": 0.68, "contribution": 13, "explanation": "42 symbols depend on the changed code" },
      { "name": "history", "rawValue": 0.55, "normalized": 0.55, "contribution": 10, "explanation": "2 usual co-change partners are not in this diff" },
      { "name": "depth", "rawValue": 4, "normalized": 0.67, "contribution": 7, "explanation": "Impact propagates 4 levels" },
      { "name": "uncertainty", "rawValue": 3, "normalized": 0.3, "contribution": 4, "explanation": "3 calls could not be resolved" },
      { "name": "size", "rawValue": 86, "normalized": 0.2, "contribution": 3, "explanation": "86 lines changed in 3 files" }
    ]
  },
  "summary": null,
  "items": [
    {
      "id": "item_01JDA1PA01",
      "rank": 1,
      "kind": "route",
      "ref": {
        "symbol": "src/api/routes/checkout.ts#POST /checkout",
        "file": "src/api/routes/checkout.ts",
        "line": 27,
        "url": "https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/api/routes/checkout.ts#L27"
      },
      "depth": 3,
      "source": "STATIC",
      "isChanged": false,
      "isPublicSurface": true,
      "evidence": [
        {
          "edgeKind": "call",
          "resolution": "SEMANTIC",
          "from": { "symbol": "src/api/routes/checkout.ts#handleCheckout", "file": "src/api/routes/checkout.ts", "line": 41, "url": "https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/api/routes/checkout.ts#L41" },
          "to": { "symbol": "src/billing/invoice.ts#calculateTotal", "file": "src/billing/invoice.ts", "line": 88, "url": "https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/billing/invoice.ts#L88" }
        }
      ],
      "dismissed": null
    }
  ],
  "itemsTotal": 38,
  "tests": {
    "selected": [
      { "testId": "src/billing/__tests__/invoice.test.ts", "file": "src/billing/__tests__/invoice.test.ts", "name": null, "via": "both" }
    ],
    "selectedCount": 14,
    "totalTestFiles": 412,
    "command": "pnpm vitest run src/billing/__tests__/invoice.test.ts src/api/__tests__/checkout.test.ts",
    "runner": "vitest",
    "estMinutesSaved": 11.5,
    "narrowedFrom": "turborepo"
  },
  "testGaps": [
    { "ref": { "symbol": "src/billing/rounding.ts#roundHalfEven", "file": "src/billing/rounding.ts", "line": 12, "url": "https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/billing/rounding.ts#L12" }, "kind": "function" }
  ],
  "unresolved": {
    "count": 3,
    "byReason": { "dynamic_import": 1, "eval": 0, "computed_call": 2, "untyped_any": 0, "parse_timeout": 0, "unsupported_syntax": 0 },
    "samples": [
      { "ref": { "symbol": "src/plugins/loader.ts#loadPlugin", "file": "src/plugins/loader.ts", "line": 19, "url": "https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/plugins/loader.ts#L19" }, "reason": "dynamic_import" }
    ]
  },
  "warnings": [],
  "checkRunUrl": "https://github.com/team-ragnarok/storefront/runs/31415926",
  "commentUrl": "https://github.com/team-ragnarok/storefront/pull/482#issuecomment-2718281828"
}
```

**Rendering rules the web app must follow**
- Show `"uncalibrated"` next to the score whenever `risk.calibrated` is `false`.
- Always show `unresolved.count`, even when it is `0`.
- Do not read `commentUrl: null` as "low risk": the comment may not be posted yet, or posting failed. A low-risk report can have a link, because the PR has one comment and an earlier push may have been above the threshold.
- Render `terms` in the order given; never re-sort.
- Show `summary` only if non-null; never generate text client-side.

**Errors:** `404 not_found`

### E11 · `GET /predictions/{predictionId}/graph`

Blast-radius graph shaped for Cytoscape.js.

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `depth` | int 1–6 | 6 | Max depth from changed symbols |
| `source` | comma list of `ImpactSource` | all | e.g. `source=STATIC,BOTH` |
| `limit` | int 50–2000 | 500 | Max nodes; lowest-ranked nodes are dropped first |

**200**

```ts
type GraphResponse = {
  predictionId: string;
  nodes: {
    id: string;                 // stable within a prediction (= item id, or node_ for changed symbols)
    label: string;              // short symbol name
    kind: ItemKind;
    ref: SymbolRef;
    depth: number;
    source: ImpactSource;
    isChanged: boolean;
    isPublicSurface: boolean;
    riskContribution: number;   // 0–1, for node sizing
    hasTestGap: boolean;
  }[];
  edges: {
    id: string;
    source: string;             // node id (Cytoscape naming)
    target: string;
    edgeKind: EdgeKind;
    impactSource: 'STATIC' | 'HISTORY';
    resolution: Resolution | null;   // null for cochange edges
  }[];
  totalNodes: number;           // before limit
  truncated: boolean;
};
```

```json
{
  "predictionId": "pred_01JDA1P9Q8",
  "nodes": [
    { "id": "node_calculateTotal", "label": "calculateTotal", "kind": "function", "ref": { "symbol": "src/billing/invoice.ts#calculateTotal", "file": "src/billing/invoice.ts", "line": 88, "url": "https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/billing/invoice.ts#L88" }, "depth": 0, "source": "STATIC", "isChanged": true, "isPublicSurface": false, "riskContribution": 0.9, "hasTestGap": false },
    { "id": "item_01JDA1PA01", "label": "POST /checkout", "kind": "route", "ref": { "symbol": "src/api/routes/checkout.ts#POST /checkout", "file": "src/api/routes/checkout.ts", "line": 27, "url": "https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/api/routes/checkout.ts#L27" }, "depth": 3, "source": "STATIC", "isChanged": false, "isPublicSurface": true, "riskContribution": 0.8, "hasTestGap": false }
  ],
  "edges": [
    { "id": "edge_0001", "source": "item_01JDA1PA01", "target": "node_calculateTotal", "edgeKind": "call", "impactSource": "STATIC", "resolution": "SEMANTIC" }
  ],
  "totalNodes": 39,
  "truncated": false
}
```

Edges point from dependent to dependency (caller → callee), matching the evidence direction.

**Errors:** `404 not_found` · `422 validation_failed` (bad `depth`, `source` or `limit`)

---

## 11. Feedback (dismissals)

### E12 · `POST /predictions/{predictionId}/items/{itemId}/dismissals`

Records "this prediction is wrong" for one affected item. Feeds the Outcome Store and calibration.

**Request**

```json
{ "reason": "dynamic_dispatch", "note": "Handler is registered at runtime, not called here" }
```

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `reason` | `DismissalReason` | yes | |
| `note` | string | only if `reason = other` | 1–500 chars |

**201**

```json
{
  "id": "dis_01JDA2B7C8",
  "predictionId": "pred_01JDA1P9Q8",
  "itemId": "item_01JDA1PA01",
  "reason": "dynamic_dispatch",
  "note": "Handler is registered at runtime, not called here",
  "createdAt": "2026-11-29T10:02:11Z",
  "undoableUntil": "2026-11-30T10:02:11Z"
}
```

**Errors:** `404 not_found` · `409 conflict` (this user already dismissed this item; body includes `existingDismissalId`) · `422 validation_failed` · `403 csrf_failed`

The web app applies this optimistically and rolls back on any error.

### E13 · `DELETE /dismissals/{dismissalId}`

Undo by the same user within 24 hours.

**Responses:** `204` · `403 forbidden` (not the author) · `404 not_found` · `410 undo_window_expired`

---

## 12. Accuracy

### E14 · `GET /repos/{repoId}/accuracy`

Backtest results against the four baselines, plus live trends. Feeds the accuracy page and the enforced-test-selection gate.

**200**

```ts
type AccuracyResponse = {
  repoId: string;
  backtest: null | {
    runId: string;                  // bt_
    status: 'running' | 'completed' | 'failed';
    preregistrationHash: string;    // sha256 of evaluation/preregistration.md at run time
    labelTiers: ('T1' | 'T2' | 'T3')[];
    prCount: number;
    completedAt: string | null;
    reportUrl: string | null;       // published report
    methods: {
      method: BaselineMethod;
      recallAt10: number;
      recallAt25: number;
      precisionAt10: number;
      precisionAt25: number;
    }[];                            // always 5 rows: ahal + 4 baselines
    recallCurve: { method: BaselineMethod; points: { k: number; recall: number }[] }[];
    testSelection: { recall: number; ciTimeSavedPercent: number } | null;
  };
  live: {
    dismissalRateByWeek: { weekStart: string; rate: number | null; shownItems: number }[];
    unresolvedRateByWeek: { weekStart: string; rate: number }[];
  };
  gates: {
    enforcedTestSelectionEligible: boolean;
    reason: string | null;          // why not eligible, e.g. "Test-selection recall 0.92 < 0.95"
  };
};
```

```json
{
  "repoId": "repo_01JD8Y6Q3W",
  "backtest": {
    "runId": "bt_01JD9A0F7H",
    "status": "completed",
    "preregistrationHash": "sha256:7c1e…",
    "labelTiers": ["T1", "T2", "T3"],
    "prCount": 200,
    "completedAt": "2026-11-20T09:30:00Z",
    "reportUrl": "https://ahal.dev/benchmarks/bt_01JD9A0F7H",
    "methods": [
      { "method": "ahal", "recallAt10": 0.49, "recallAt25": 0.64, "precisionAt10": 0.31, "precisionAt25": 0.19 },
      { "method": "cochange", "recallAt10": 0.38, "recallAt25": 0.51, "precisionAt10": 0.24, "precisionAt25": 0.15 },
      { "method": "static", "recallAt10": 0.35, "recallAt25": 0.47, "precisionAt10": 0.22, "precisionAt25": 0.14 },
      { "method": "directory", "recallAt10": 0.27, "recallAt25": 0.36, "precisionAt10": 0.17, "precisionAt25": 0.11 },
      { "method": "changed_files", "recallAt10": 0.21, "recallAt25": 0.21, "precisionAt10": 0.21, "precisionAt25": 0.21 }
    ],
    "recallCurve": [
      { "method": "ahal", "points": [ { "k": 5, "recall": 0.33 }, { "k": 10, "recall": 0.49 }, { "k": 25, "recall": 0.64 }, { "k": 50, "recall": 0.74 }, { "k": 100, "recall": 0.81 } ] }
    ],
    "testSelection": { "recall": 0.96, "ciTimeSavedPercent": 0.34 }
  },
  "live": {
    "dismissalRateByWeek": [
      { "weekStart": "2026-11-16", "rate": 0.21, "shownItems": 140 },
      { "weekStart": "2026-11-23", "rate": 0.17, "shownItems": 155 }
    ],
    "unresolvedRateByWeek": [
      { "weekStart": "2026-11-16", "rate": 0.10 },
      { "weekStart": "2026-11-23", "rate": 0.09 }
    ]
  },
  "gates": { "enforcedTestSelectionEligible": true, "reason": null }
}
```

`backtest` is `null` until the onboarding backtest has run (shortly after backfill completes).

**Errors:** `404 not_found`

---

## 13. Settings

### E15 · `GET /repos/{repoId}/settings`

**200** (with `ETag` header)

```ts
type RepoSettings = {
  repoId: string;
  mode: RepoMode;                       // default 'advisory'
  commentThreshold: number;             // 0–100, default 30: no PR comment below this score
  enforceTestSelection: boolean;        // default false
  enforceTestSelectionEligible: boolean;   // read-only, from accuracy gate
  llmSummary: boolean;                  // default false
  budget: {
    computeMinutesPerMonth: number;     // default 600
    llmTokensPerMonth: number;          // default 0 (LLM off)
  };
  usage: {                              // read-only
    computeMinutesThisMonth: number;
    llmTokensThisMonth: number;
    periodStart: string;
  };
  updatedAt: string;
  updatedBy: { login: string } | null;
};
```

```json
{
  "repoId": "repo_01JD8Y6Q3W",
  "mode": "advisory",
  "commentThreshold": 30,
  "enforceTestSelection": false,
  "enforceTestSelectionEligible": true,
  "llmSummary": false,
  "budget": { "computeMinutesPerMonth": 600, "llmTokensPerMonth": 0 },
  "usage": { "computeMinutesThisMonth": 212.4, "llmTokensThisMonth": 0, "periodStart": "2026-11-01T00:00:00Z" },
  "updatedAt": "2026-11-20T08:12:00Z",
  "updatedBy": { "login": "shreekumar-b" }
}
```

### E16 · `PATCH /repos/{repoId}/settings`

Partial update; only writable fields are accepted. Send `If-Match: <ETag>` to avoid overwriting someone else's change (optional, recommended).

**Request**

```json
{ "mode": "required_high", "commentThreshold": 40, "llmSummary": true, "budget": { "llmTokensPerMonth": 200000 } }
```

| Field | Type | Rules |
| --- | --- | --- |
| `mode` | `RepoMode` | |
| `commentThreshold` | int | 0–100 |
| `enforceTestSelection` | boolean | Setting `true` requires `enforceTestSelectionEligible = true`, else `409 gate_not_met` |
| `llmSummary` | boolean | If `true`, `budget.llmTokensPerMonth` must end up > 0 |
| `budget.computeMinutesPerMonth` | int | 60–100,000 |
| `budget.llmTokensPerMonth` | int | 0–50,000,000 |

Unknown or read-only fields → `422 validation_failed`.

**200** `RepoSettings` (updated, new `ETag`)

**Errors:** `403 forbidden` (not repo admin/maintain) · `403 csrf_failed` · `404 not_found` · `409 gate_not_met` · `412 precondition_failed` · `422 validation_failed`

Every successful change is written to the audit log.

---

## 14. System endpoints (backend only)

Not used by the web app. Documented so both agents share one picture. S05 and S06 are called by AHAL's GitHub Actions (`actions/`).

### S01 · `POST /webhooks/github`

| Header | Required | Notes |
| --- | --- | --- |
| `X-GitHub-Event` | yes | Event name |
| `X-GitHub-Delivery` | yes | Delivery GUID; used for deduplication (kept 7 days) |
| `X-Hub-Signature-256` | yes | HMAC-SHA256 of the raw body with the App's webhook secret |

**Handled events**

| Event | Actions | Effect |
| --- | --- | --- |
| `installation` | `created`, `deleted`, `suspend`, `unsuspend` | Create/disable tenant; `deleted` schedules data deletion (≤ 30 days) |
| `installation_repositories` | `added`, `removed` | Register repo and enqueue `backfill-repo`; or disable repo |
| `pull_request` | `opened`, `synchronize`, `reopened`, `ready_for_review` | Enqueue `analyze-pr` (job ID = repo + PR number; newer push cancels older) |
| `pull_request` | `closed` | Record merge/close; start the 14-day outcome window if merged |
| `push` | default branch only | Enqueue `index-commit` and `mine-history` (incremental) |
| `check_run` | `rerequested` (AHAL check only) | Re-enqueue `analyze-pr` |
| `check_run` | `requested_action` (AHAL check only, `identifier: acknowledge`) | `required_high` mode: someone with write access acknowledged an `action_required` (High-risk) check; it completes as `neutral` and the acknowledgement is written to the audit log. A check that is not `action_required`, or was already acknowledged, is left as it is |
| `workflow_run` | `completed` | Enqueue `ingest-ci` |
| `deployment_status` | any | Stored only (Stage 2 data collection) |

**Responses**
- `202` `{ "accepted": true, "deliveryId": "…" }` — queued
- `200` `{ "duplicate": true, "deliveryId": "…" }` — already processed
- `204` — valid signature, event ignored
- `400 bad_request` — `X-GitHub-Event` or `X-GitHub-Delivery` missing, or the body is not JSON
- `401 invalid_signature`
- `503 unavailable` — the queue could not take the job; the delivery is not marked as processed, so a redelivery is handled. GitHub does not retry failed deliveries itself: the worker's sweep asks GitHub to redeliver deliveries that failed with a 5xx or no answer (up to 5 attempts within 6 hours), and a delivery can also be redelivered by hand

The handler must respond within 2 seconds; all work happens in the worker.

### S02 · `GET /healthz`

`200 { "status": "ok" }` if the process is up. No dependency checks.

### S03 · `GET /readyz`

`200 { "status": "ready", "checks": { "postgres": "ok", "redis": "ok" } }` or `503` with the failing check marked `"fail"`.

### S04 · `GET /metrics`

Prometheus text format. Private network only; `404` from the public internet. Includes per-stage analysis timings, queue depth, UNRESOLVED rate, check latency p50/p95, error rates.

### S05 · `POST /actions/coverage`

Sent by the `coverage-recorder` Action (`actions/coverage-recorder`), normally nightly on the default branch. It runs each test file alone with coverage and uploads which source lines each test file executed. **Paths and line numbers only, never source.**

| Header | Required | Notes |
| --- | --- | --- |
| `Authorization` | yes | `Bearer <OIDC token>`; audience `ahal` |
| `Content-Encoding` | no | `gzip` allowed |

```json
{ "v": 1, "sha": "<40-hex commit the tests ran on>", "runner": "vitest",
  "entries": [ { "testFile": "src/billing/__tests__/invoice.test.ts", "file": "src/billing/invoice.ts", "ranges": [[1, 12], [20, 31]] } ] }
```

- Paths are repo-relative POSIX paths without `.` or `..` segments; `ranges` are 1-based inclusive line ranges (at most 2 147 483 647), sorted and non-overlapping. `entries` has at least one entry: a run that recorded nothing is not uploaded.
- Caps: 10 MB decompressed, 200 000 entries, 10 000 ranges per entry.
- `sha` must equal the token's `sha` claim; the token's `ref` must be the repo's default branch and its `event_name` `push`, `schedule` or `workflow_dispatch` (never a PR event such as `pull_request_target`).
- The token is checked before the body is read.
- Coverage is kept 12 months. A prediction uses the upload of the commit nearest its base among the base and its ancestors (`git rev-list` order, up to 2 000 commits back; never a commit after the base; the latest upload when one commit has several). If that commit is more than 14 days older than the base, the report carries the `coverage_stale` warning.

**Responses**
- `202` `{ "uploadId": "cov_…", "entries": 1234 }` — stored
- `400 bad_request` — not JSON, not valid gzip, or over 10 MB (raw or decompressed)
- `401 unauthenticated` — missing, invalid or expired token, or wrong audience or issuer
- `404 not_found` — the token's repository is not installed or not enabled
- `409 conflict` — `sha` differs from the token, or the run is not a push, schedule or manual run on the default branch
- `422 validation_failed` — malformed body or paths, or over 200 000 entries
- `429 rate_limited` — more than 30 uploads per repository per hour; `Retry-After` gives the seconds to wait

### S06 · `GET /actions/selected-tests?pr=<n>&sha=<head sha>`

Called by the `select-tests` Action on `pull_request`. The token must come from the same repository and the same PR (`ref` is `refs/pull/<pr>/merge`); otherwise `404`.

```json
{ "mode": "selected", "reason": "enforced: 4 of 120 test files", "runner": "vitest",
  "command": "pnpm vitest run src/billing/__tests__/invoice.test.ts …",
  "files": ["src/billing/__tests__/invoice.test.ts"] }
```

| `mode` | When | `files` / `command` |
| --- | --- | --- |
| `selected` | `enforceTestSelection` is on, the gate still holds (`enforceTestSelectionEligible`, §13), the PR has a completed, non-partial prediction for exactly `sha`, and its runner is `jest` or `vitest` | the prediction's `tests.selected` files and `tests.command` |
| `pending` | the prediction for `sha` is queued or running, or not created yet | empty / `null` |
| `all` | anything else; `reason` says why (e.g. `gate not met: recall 0.91 < 0.95`, `enforcement off`, `prediction partial`) | empty / `null` |

The Action treats `all`, a timeout and every error as "run everything": it never fails the customer's build.

**Responses:** `200` as above · `401 unauthenticated` · `404 not_found` · `422 validation_failed` · `429 rate_limited` (600 per repository per hour, with `Retry-After`)

A repository that is not set up answers `404` and is remembered for 2 minutes, so a repository installed or re-enabled just now may answer `404` briefly. The `sha` query is not tied to the token (a `pull_request` token's `sha` is the merge commit), so a run can read the selection of any head of its own PR, never of another PR.

---

## 15. Mocks and endpoint status

Every endpoint has fixtures in `shared/contracts/mocks/<endpointId>/`, one file per state. MSW serves them when `VITE_API_MODE=mock`. Each fixture is validated against its schema in CI (`pnpm contracts:check`). The API can also serve them live with `API_SERVE_MOCKS=true` (non-production only); it returns each endpoint's `default` state, or its first state when there is no `default`.

**Local sign-in against the seeded mock world** (`pnpm db:seed:mock-world`, non-production only): either the dev fake GitHub (`pnpm --filter @ahal/api dev:fake-github`, which signs everyone in as the mock user), or a real test OAuth App with `SEED_USER_GITHUB_LOGIN=<login>`, which shows that login the mock world's repositories as admin without a GitHub access check. Both use the real OAuth code path; the config refuses the switch when `NODE_ENV=production`.

**Fixture envelope.** Every fixture file is a JSON envelope, not a bare body:

```json
{ "status": 200, "headers": { "ETag": "\"v1\"" }, "body": { } }
```

| Field | Required | Notes |
| --- | --- | --- |
| `status` | yes | HTTP status. Must be a documented response of that endpoint; `body` is validated against the schema for this status. |
| `headers` | no | Response headers to send (`ETag`, `Location`, `Set-Cookie`, `Retry-After`, …). |
| `body` | for statuses with a body | Omitted for `204`, `302` and `304`. Error states (e.g. `E12/conflict.json`) carry a `ProblemDetails` body. |

Shared error fixtures live in `mocks/errors/<status>.json` with the same envelope. `mocks/E11/large.json` and `mocks/E11/truncated.json` are generated by the seeded script `scripts/gen-graph-fixtures.ts` (`pnpm --filter @ahal/contracts gen:graph-fixtures`); CI fails if they drift from it. All fixtures describe one coherent world (org `team-ragnarok`; repos `storefront`, `billing-service`, `docs-site`; PR #482 → `pred_01JDA1P9Q8`), so the web app can click through every screen on mocks.

**Required mock states**

| Endpoint | Fixture files |
| --- | --- |
| E04 `/me` | `default.json`, `no-installations.json` |
| E05 `/repos` | `default.json`, `empty.json`, `backfilling.json`, `low-history.json`, `backfill-failed.json` |
| E07 overview | `default.json`, `backfilling.json`, `no-data.json` |
| E08 PR list | `default.json`, `empty.json`, `mixed-status.json` (queued, running, partial, over_budget, failed) |
| E10 prediction | `high.json`, `medium.json`, `low.json`, `partial.json`, `over-budget.json`, `low-history.json`, `with-summary.json`, `zero-unresolved.json` |
| E11 graph | `small.json` (≈40 nodes), `large.json` (500 nodes), `truncated.json` |
| E12 dismissal | `created.json`, `conflict.json` |
| E14 accuracy | `default.json`, `no-backtest.json`, `not-eligible.json` |
| E15/E16 settings | `default.json`, `non-admin.json`, `gate-not-met.json` (409) — E15: `default`, `non-admin`; E16: `default`, `gate-not-met` |
| E01, E02, E03, E06, E09, E13 (no listed states) | `default.json` (E01/E02: `302`; E03/E13: `204`) |
| Errors | `401.json`, `403.json`, `404.json`, `422.json`, `429.json`, `500.json`, `501.json` |

**Endpoint status** (Claude Code updates this table when a contract test passes against the live API). *Live (local)*: every mock state replays against the real handlers on Postgres 16 and Redis 7 with a fake GitHub (`backend/apps/api/test/contract.live.int.test.ts`). *Live (staging)*: the same against a deployed environment; there is no staging deploy yet.

| Endpoint | Mock ready | Live (local) | Live (staging) | Target milestone |
| --- | --- | --- | --- | --- |
| E01–E04 | ☑ | ☑ | ☐ | B7 |
| E05–E07 | ☑ | ☑ | ☐ | B7 |
| E08–E09 | ☑ | ☑ | ☐ | B7 |
| E10 | ☑ | ☑ | ☐ | B7 |
| E11 | ☑ | ☑ | ☐ | B7 |
| E12–E13 | ☑ | ☑ | ☐ | B7 / B8 |
| E14 | ☑ | ☑ | ☐ | B7 (needs B5 data) |
| E15–E16 | ☑ | ☑ | ☐ | B7 |
| S01–S04 | n/a | ☑ (S01 B6; S02–S04 checked in the API-contract walkthrough) | ☐ | B6 / B9 |
| S05–S06 | n/a | ☑ (`backend/apps/api/test/actions.int.test.ts`; both Actions end to end in `backend/apps/worker/test/actions.e2e.int.test.ts`; real GitHub run: owner, `docs/actions.md`) | ☐ | B11 |

---

## 16. Change process

1. **Request.** A frontend session (or anyone) adds a request to `docs/agents/api-requests.md`: endpoint, field, why, which screen.
2. **Change.** Claude Code edits the Zod schemas, runs `pnpm contracts:build` (regenerates `openapi.yaml` and `generated/`, validates mocks), updates this file and the mocks in the **same PR**.
3. **Check.** CI `contracts.yml` fails on a stale spec, an invalid mock, or an unlabelled breaking change (`oasdiff`).
4. **Breaking changes** need the `breaking-contract` label and a matching `frontend/` update merged the same day; otherwise add a new field and deprecate the old one.
5. **Consume.** A frontend session runs `pnpm --filter @ahal/web gen:api` and adapts.

### Changelog

| Version | Date | Change |
| --- | --- | --- |
| 1.0 | 2026-11-29 | Initial contract: E01–E16, S01–S04 |
| 1.1 | 2026-11-29 | Paths updated for the `frontend/` · `backend/` · `shared/` repo layout; no API changes |
| 1.2 | 2026-11-29 | Fixture envelope documented; 501 not_implemented added; all mocks ready |
| 1.3 | 2026-12-06 | S01 handles `check_run.requested_action` (Acknowledge in `required_high` mode); S01 documents its `400 bad_request` and `503 unavailable` responses. Additive |
| 1.4 | 2026-12-07 | E01–E16 live (local). Wording only, no schema change: E10's `ETag` covers the caller's dismissals (was "cache forever"); `GET`s send `Cache-Control: private, no-cache`; `401`/`403 csrf_failed` are checked before `422`; a revoked GitHub authorisation ends the session. Status table gains a *Live (local)* column |
| 1.5 | 2026-12-09 | Wording only, no schema change: `tests.estMinutesSaved` (E10) and E07 `ciMinutesSaved` are now populated from ingested CI test durations (B8) and their null rules are documented |
| 1.5.1 | 2026-12-19 | Documentation only, no schema or meaning change: E01–E16 and S01–S04 re-verified live (local) by the API-contract walkthrough (`docs/progress/API-CONTRACT.md`); local sign-in can also use `SEED_USER_GITHUB_LOGIN` (dev only, §15) |
| 1.6.0 | 2026-12-19 | Additive: S05 `POST /actions/coverage` and S06 `GET /actions/selected-tests` for AHAL's GitHub Actions (B11), authenticated by GitHub Actions OIDC (§2); ID prefix `cov_`. No new error code: over-cap bodies use `bad_request` and `validation_failed`, so the shared error `code` enum is unchanged. No change to E01–E16 or S01–S04 |
| 1.6.1 | 2026-12-22 | Wording only, no schema change: tighter rate limits on writes and sign-in (§1), and a write whose `Origin` is not the web app's gets the existing `403 csrf_failed` (§2) |
| 1.7.0 | 2026-12-22 | From the frontend API audit. Added: `calibrated` in E09's `predictions[]`; `commentUrl` (E10) is filled in once the comment is posted, and null no longer means "low risk"; `503 unavailable` is documented on E03–E16 and always sent with `Retry-After`. **Changed:** E01 and E02 redirect every failure to `/login?error=<code>` instead of answering `400`/`429`/`500` JSON; a malformed ID in the path is `404 not_found` on E06–E16 (was `422`) |
