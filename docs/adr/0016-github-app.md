# ADR 0016 — GitHub App: webhook intake, supersede, deterministic IDs, one check and one comment

- Status: accepted (B6, 2026-12-06)
- Deciders: backend agent; owner approved the B6 plan (local E2E now, real-GitHub run later; comment format derived
  from the implementation plan, since `docs/prd.md` is not in the repository)

## Context

B6 turns the offline pipeline (B2 graph → B3 history → B4 report) into a product:

- every push to a PR is analysed;
- the result appears as one check run and at most one comment (FR-01/02, US-01–06);
- the webhook handler must answer within 2 s;
- duplicate, out-of-order and dropped deliveries must not produce wrong or duplicate output;
- the customer's build is never failed;
- tokens and source text are never stored.

## Decisions

### 1. Webhook intake: Redis only, no database in the handler

S01 runs these steps:

1. Verify the signature (raw body).
2. Plan the jobs: a pure function from the event to queue jobs, validated against the queue payload schemas.
3. Claim the delivery: `SET ahal:delivery:<id> NX EX 7d`. An existing key → `200 duplicate`.
4. Enqueue.

If enqueueing fails, the delivery key is deleted and the handler answers `503 unavailable` (Retry-After 60), so a
redelivery is processed instead of being taken for a duplicate.

GitHub does not retry failed deliveries itself. A **redelivery sweep** in the worker (every 5 minutes, one worker
elected by a Redis lock) lists `GET /app/hook/deliveries` with the App JWT and asks GitHub to redeliver each event
whose every attempt failed with a 5xx or no answer: at most 5 attempts, within 6 hours. A `400` or `401` is final.
Redeliveries keep their GUID, so one already handled answers `200 duplicate`.

Database work (installations, repositories, PR close, Acknowledge) goes to a new **`github-sync`** queue. A malformed
payload for a handled event is `400` and is not claimed.

S01 gains documented `400` and `503` responses (contract 1.3, additive).

### 2. Supersede (FR-02): latest head per PR, compare-and-set on `updated_at`

`ahal:latest:<repoId>:<pr>` holds `{sha, updatedAt}`. A Lua script updates it in one of three ways:

Timestamps are compared as epoch milliseconds, not strings.

| Delivery | Result | Effect |
| --- | --- | --- |
| Newer head | `advanced` | The previous head's waiting job is removed |
| Older (`updated_at` earlier) | `stale` | The delivery is accepted and dropped |
| Same head | `current` | It is enqueued again, so a delivery whose enqueue failed is not lost; the job ID dedupes it |
| Different head, same `updated_at` | `advanced`, tie | GitHub's timestamps have one-second precision, so the order is unknown. The key is marked **ambiguous**, no job is removed, and the jobs ask GitHub (`GET /pulls/{n}`) for the current head before each write |
| `pull_request.closed` | `advanced` to `closed` | The open head's waiting job is removed; nothing more is posted until a reopen (newer `updated_at`) |

Stored PR rows follow the same order: `pull_requests.github_updated_at` holds the `updated_at` of the last event
applied, and an older event changes nothing. A late job therefore cannot move the head back or reopen a closed PR.

- Job IDs are `<repoId>.<pr>.<headSha>`. BullMQ forbids `:` in custom IDs, so the kickoff's colons became dots.
- A check re-run gets `.<…>.rerun-<deliveryId>` and runs only while its head is still the latest.
- The worker re-reads the key before **every** GitHub write. A head superseded mid-run completes its own check as
  `skipped` ("Superseded by a newer push") and posts no report or comment.
- A check is never left `in_progress`. It is created inside the job's error handling; a retry of the same job (or a
  stalled job's restart) reuses it through `analyses.job_id`; on a final error the check is completed first
  (`neutral` with a note, or `skipped` when the head is no longer current).

### 3. Deterministic IDs

`inst_`, `repo_` and `pr_` IDs are fixed-width Crockford base32 of GitHub's numeric IDs (`@ahal/contracts` `ids.ts`).
The API can name rows without a database round trip, and a replayed delivery maps to the same rows.

`pred_` = base32 of the first 128 bits of `sha256(prId + "\0" + inputHash)`. The same PR on the same inputs gets the
same ID. Predictions are immutable, so re-analysing an unchanged head is an idempotent insert. This was verified in the
E2E: a check re-run left one row.

### 4. GitHub client: `fetch` + `node:crypto`, no Octokit

- The App JWT is RS256 signed with `node:crypto`: `iat` = now − 60 s, `exp` = iat + 10 min.
- Installation tokens are cached until 5 minutes before they expire.
- The client makes six REST calls in all, so a full SDK would add dependencies for little. No new dependency.
- 5xx, 429 and secondary rate limits are retryable (BullMQ backoff); a retry reuses the stored check run ID.

### 5. Check run and comment

- **One check per head**, "AHAL risk".
  - Normally `neutral`.
  - `required_high` mode with High risk: `action_required` with an **Acknowledge** action
    (`check_run.requested_action`). An acknowledgement makes it `neutral` and writes `audit_log`. Only an
    `action_required` check the tenant's analyses created can be acknowledged, and only once (`analyses.conclusion`,
    `acknowledged_by/at`). GitHub offers the button to people with write access.
  - An internal error completes the check `neutral` with a short note: no paths, tokens or stack.
- **One comment per PR.**
  - It is found by the stored `comment_id`, else by the hidden marker `<!-- ahal:report -->` (up to 10 pages) in a
    comment **this App wrote** (`performed_via_github_app`), and edited in place. Anyone can paste the marker; only
    the App's own comment counts.
  - A per-PR Redis lock surrounds the upsert, so a push and a check re-run of one PR cannot both create a comment.
  - It is created only at or above `commentThreshold`.
  - When a later push falls below the threshold, an existing comment becomes a short "now below the threshold" note.
- **Renderers** are pure and snapshot-tested on every E10 state, plus failed, action_required, superseded and now-low.
  - The comment has: header (band, score, tags), status note, AI summary when present, top-3 "why" terms, top-5 items
    with blob links, tests with a copy command, test gaps, UNRESOLVED by reason, warnings, and a footer (SHAs, weights,
    links).
  - Markdown-significant characters from repository content are escaped, link targets are percent-encoded, and
    inline code cannot be broken out of. A comment is capped at 60,000 characters (GitHub's limit is 65,536).

### 6. Repository access: bare mirrors, token in the environment only

Each repository has one bare clone under `AHAL_WORKDIR/repos/<repoId>.git`.

- The git fetch uses its own installation token, narrowed to that repository and `contents: read`. It goes to git
  only through `GIT_CONFIG_COUNT/KEY/VALUE` (`http.extraHeader`) for that one fetch. The stored remote is the
  token-free URL.
- A mirror is deleted when its repository is removed from the App or the App is uninstalled.
- A fetch brings the default branch, `refs/pull/<n>/head` and any missing base or head commit. Fetches for one
  repository are serialized per process.
- Analyses use temporary worktrees from the mirror (`analyzeRepo`). Nothing from the repository is executed:
  install stays off.
- It is a full clone, not blobless: a blobless mirror would need the token again for lazy blob fetches during
  mining and blame.

B3's `RepoCheckout` is now backed by these mirrors, so `backfill-repo` and `mine-history` run for real.

### 7. Analysis pipeline (`analyze-pr`)

1. Resolve the tenant: an unknown installation or repository retries (an event can arrive before `installation.created`
   is processed). A suspended installation or a removed repository is skipped.
2. Create the check, or reuse it on a retry.
3. Fetch, then take `merge-base(base, head)` as the diff base (GitHub's three-dot diff).
4. Run `analyzeRepo`:
   - the base index: the per-process LRU (`baseIndexed`, new option), else the stored snapshot of the base commit
     (`storedBaseIndex`), else a fresh index. A fresh base is stored with `saveSnapshot` after the check and comment
     are written, off the latency path; a failure to store it is logged and ignored;
   - a stored base is used only when it was built the way this run asks: `graph_snapshots.semantic` is true for a
     SCIP-resolved snapshot, false for structural (no SCIP, or SCIP failed). One snapshot is stored per commit, so a
     structural base stored while over budget is re-indexed (not replaced) by later SCIP runs;
   - history strictly before the base from the B3 store (`historyAtBaseFromStore`, hard rule 5);
   - injected identities, status and links (new `report.meta` option).
5. Set the status:
   - `over_budget` once the monthly compute budget is spent (no SCIP);
   - `partial` on parse timeouts, high UNRESOLVED or a failed SCIP run;
   - `low_history` tier under 500 commits, from B4.
6. `savePrediction` and usage accounting in one transaction.
7. Complete the check, then write the comment.

### 8. Storage

- Public migration `0001`: installations gain `suspended_at` and `deletion_due_at` (30 days; the deletion job is B9).
- Tenant migration `0003`:
  - repos gain `github_repo_id`, `disabled_at`, `settings` and `commit_count`;
  - new tables `pull_requests`, `analyses` (the E08 lifecycle) and `predictions` (immutable; unique per PR and input
    hash);
  - `prediction_graphs`, capped at 5,000 nodes;
  - `repo_usage`, monthly compute in ms;
  - `graph_snapshots.semantic` (true SCIP, false structural, NULL when unknown: B2 rows and the CLI).

### 9. Shared history reader

`historyAtBase`, `historyInputOf` and the partner pairs moved from `@ahal/bench` to `@ahal/history` (ADR 0015
follow-up). The CLI, the backtest (re-export) and the worker share one leakage-tested reader. The store variant
reads only rows strictly before the base.

### 10. Permissions

`APP_PERMISSIONS` (`@ahal/github`) is the App's manifest: checks write, **pull requests write** (the PR comment;
GitHub allows issue comments on a PR with either `issues: write` or `pull_requests: write`), contents, metadata,
issues and actions read. The fake GitHub enforces it and the narrowed tokens, so a missing permission fails locally.
The first plan listed pull requests as read-only, which would have made every comment a 403. Requesting
`pull_requests: write` goes beyond the kickoff's permission list; **the owner approved it on 2026-12-06**. It is the
narrower choice: `issues: write` would also allow editing issues.

## Consequences

- The webhook path has no database dependency: Postgres being down delays analysis, not webhook intake.
- A redelivery after a Redis outage is processed. A delivery older than the PR's latest head never produces output.
- **A worker calls `GET /app/hook/deliveries` every 5 minutes** (App JWT; no extra permission).
- **Proven locally, not against real GitHub.** Payloads were constructed from GitHub's documented schemas, and the REST
  API was a fake that checks JWTs and tokens. The real-GitHub run is documented in `docs/github-app.md` §4 and left
  to the owner. The first real run may find shape mismatches.
- **Mirrors use disk** (a full clone per repository); a cleanup policy is B9.
- **Base snapshots are stored by `analyze-pr`** on first use, so a cold base is indexed once per commit, not once
  per worker process. Building default-branch snapshots on push belongs to `index-commit`, which is still a stub.
- **GitHub issue lookups for fix tiers** (B3's online tier) are not wired into the App's mining yet: offline tiers
  only.

## Alternatives considered

- **Octokit (`@octokit/app`, `@octokit/rest`).** Rejected: several new dependencies for six calls. The JWT and token
  cache are about 60 lines with `node:crypto` and `fetch`.
- **Database-backed dedupe in the handler.** Rejected: it puts Postgres on the 2 s path. Redis holds the key for the
  7 days the contract promises.
- **Job ID = repo + PR only, replacing the job on each push.** Rejected: BullMQ cannot replace an active job, and the
  latest-head key is needed anyway for running jobs.
- **Leaving a superseded head's check `in_progress`.** Rejected: GitHub keeps showing it as running on that commit.
  `skipped` with no report is honest, and it posts nothing about the old head.
- **Token in the clone URL, reset afterwards.** Rejected: the token would be on disk in the mirror config while the
  fetch ran.
- **A webhook relay (smee) for a real-GitHub E2E in this container.** Rejected: payloads would go through a third
  party without the owner's go-ahead. It is documented for the owner's own run.
