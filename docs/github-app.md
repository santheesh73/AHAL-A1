# AHAL GitHub App — setup, local development and the real end-to-end run

B6 ([ADR 0016](./adr/0016-github-app.md)). Every push to a pull request is analysed. The result appears on GitHub as
**one check run** ("AHAL risk") and **at most one PR comment**, which is edited in place. This page covers how to
register the App, how to run it locally, and the steps for the first run against real GitHub, which has **not been done
yet**. B6 was proven with a local harness and a fake GitHub API; see [B6.md](./progress/B6.md).

## 1. Register the App (least privilege)

GitHub → Settings → Developer settings → GitHub Apps → New GitHub App. Use these settings, nothing more.

| Setting | Value |
| --- | --- |
| Webhook URL | `https://<api host>/webhooks/github` (S01) |
| Webhook secret | a random 32+ byte string → `GITHUB_WEBHOOK_SECRET` (API) |
| Repository permissions | **Checks: read & write** · **Pull requests: read & write** (the one PR comment: PR comments are issue comments, which GitHub allows with `pull_requests: write`; approved by the owner on 2026-12-06, beyond the kickoff's read-only list) · **Contents: read** · **Metadata: read** · **Issues: read** · **Actions: read** (`workflow_run`, B8) |
| Organization / account permissions | none |
| Subscribe to events | Check run · Pull request · Push · Workflow run · Deployment status (installation events are always delivered) |
| Where can it be installed | Only on this account, for the beta |
| Callback URL (user authorisation, B7) | `https://<api host>/api/v1/auth/github/callback` (E02) |
| Expire user authorization tokens | **on** (8-hour tokens with single-use refresh tokens; the API refreshes them) |
| Request user authorization (OAuth) during installation | off (users sign in from the dashboard) |

These are `APP_PERMISSIONS` in `@ahal/github`; the local fake GitHub enforces them on every call. Git fetches use a
token narrowed further, to the one repository with `contents: read`.

Then:

- Generate a **private key** and store the `.pem` outside the repository (for example in a secret manager). Never commit
  it or paste it anywhere.
- Note the **App ID**.
- Generate a **client secret** and note the **Client ID** (dashboard login, B7). Treat the secret like the key.

**Handled events.** These are listed in Contract.md §14 S01:

- `pull_request` opened / synchronize / reopened / ready_for_review (drafts are skipped), and closed;
- `check_run` rerequested and `requested_action` (`acknowledge`);
- `push` to the default branch;
- `workflow_run` completed;
- `installation` and `installation_repositories`;
- `deployment_status` (logged only).

## 2. Configuration

| Process | Variable | Notes |
| --- | --- | --- |
| API | `GITHUB_WEBHOOK_SECRET` | Verifies `X-Hub-Signature-256` |
| API | `GITHUB_APP_ID` | Only the App's own check runs are acted on |
| API | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Dashboard login (E01–E04). Set both or neither; with both, `/api/v1` is live, otherwise it answers `501` (or the mocks with `API_SERVE_MOCKS=true`) |
| API | `GITHUB_OAUTH_URL`, `GITHUB_API_URL` | Defaults `https://github.com`, `https://api.github.com` (GHES: `https://<host>`, `https://<host>/api/v3`). `http://` only for localhost |
| API | `SESSION_SECRET` | Signs the session cookie and derives the key that encrypts stored GitHub user tokens. Rotating it logs everyone out |
| API, worker | `REDIS_URL` | Webhook dedupe, latest-head keys, queues |
| worker | `DATABASE_URL`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH` | Set all three or none. With none, `analyze-pr` and `github-sync` stay stubs. |
| worker | `GITHUB_API_URL` | Default `https://api.github.com`; for GitHub Enterprise Server, `https://<host>/api/v3`. Must be `https://` (`http://` only for localhost) |
| worker | `AHAL_WORKDIR` | Repository mirrors (`repos/<repoId>.git`); default `<os tmp>/ahal`. Use a persistent volume. |

**Installation tokens.**

- Tokens live about one hour and are cached in memory until 5 minutes before they expire.
- A git fetch gets its own token, narrowed to that repository and `contents: read`.
- A fetch passes the token to git only through `GIT_CONFIG_*` environment variables (`http.extraHeader`).
- The token never appears in a URL, the mirror's config, a log line or an error.
- AHAL stores no source text: symbols, paths, SHAs and numbers only.

## 3. Local development

Locally, GitHub cannot reach `localhost`. A webhook relay such as [smee.io](https://smee.io) forwards deliveries:

```bash
npx smee-client --url https://smee.io/<your channel> --target http://localhost:4000/webhooks/github
```

- Set the App's webhook URL to the smee channel while you develop.
- smee is a third-party relay: every webhook payload passes through it. Use a test App on a test repository.
- B6 did **not** use smee. The owner's rule is that no code or data goes to a third party without explicit
  go-ahead, so B6 was proven with the local harness below.

Start the stack:

```bash
docker compose -f infra/docker-compose.yml up -d
```

```bash
pnpm be:dev
```

**The local harness** (no GitHub, no relay) runs:

- the real API and workers;
- Postgres 16 and Redis 7 (Testcontainers);
- real git against a local bare repository;
- a fake GitHub REST API that verifies the App JWT and the installation token on every call.

```bash
pnpm --filter @ahal/worker test:int
```

```bash
pnpm --filter @ahal/worker e2e --clone <full clone of trpc> --pin 07180f3a07094649340d864db9f5cb4a22dfbe7b --out evaluation/reports/b6-e2e
```

The first command includes `test/e2e.int.test.ts`, which runs on a small generated repository. The second runs 20
pushes on a real repository and reports p50/p95/max from webhook to check completed.

**Dashboard against the mock world** (B7; no GitHub): seed the contract's mock data, start a fake GitHub that logs
everyone in as the mock user, and point the API at it.

```bash
pnpm db:seed:mock-world
```

```bash
pnpm --filter @ahal/api dev:fake-github
```

Then run the API with `GITHUB_CLIENT_ID=dev-client`, `GITHUB_CLIENT_SECRET=dev-secret`,
`GITHUB_OAUTH_URL=http://localhost:4010` and `GITHUB_API_URL=http://localhost:4010`, and open
`http://localhost:4000/api/v1/auth/github/login` (or the web app's login button).

**Your own GitHub login on the mock world** (dev only): with a real (test) OAuth App, set
`SEED_USER_GITHUB_LOGIN=<your login>` and seed the mock world. Sign-in is real OAuth; for that one login (case-insensitive)
the API adds the seeded installation and its repositories to what GitHub reports, as admin, so every endpoint
including E16 can be tried. It grants nothing before `pnpm db:seed:mock-world` runs, logs a warning at startup, and
the config refuses it when `NODE_ENV=production`. Every other login is checked against GitHub as usual.

## 4. The first real end-to-end run (owner: to do)

This is acceptance criterion 1 against real GitHub; B6 measured it only locally. Use your own test repository.

1. Register a **test** App as in §1, with a smee channel (or a deployed API) as the webhook URL.
2. Run the API and a worker with the variables from §2, `GITHUB_APP_PRIVATE_KEY_PATH` pointing at the `.pem`.
3. Install the App on the test repository. Expect `installation.created`, then a `backfill-repo` job: a clone into
   `AHAL_WORKDIR` and history mining. Check the worker log for `backfill-repo done`.
4. Open a PR and push 20 commits to it, waiting for each check. For each push, record the time between the push
   (the delivery's timestamp in the App's "Advanced" tab) and the check's completion (`completed_at` in
   `GET /repos/{owner}/{repo}/commits/{sha}/check-runs`).
5. Expect:
   - one check per head, **neutral** (`action_required` only in `required_high` mode with High risk);
   - **one** "AHAL" comment, edited in place, and only when the score is at or above `commentThreshold` (30 by
     default);
   - after 3 rapid pushes, only the last head gets a report (older checks end `skipped`);
   - p95 ≤ 90 s.
6. Check the replay behaviour:
   - "Redeliver" a delivery from the App's Advanced tab: it answers `200 duplicate`.
   - Re-run the check from the PR: a new check, with the same prediction.
   - Stop Redis for a minute and push: the webhook answers `503`. Start Redis again: within about 5 minutes the
     worker's sweep redelivers the event (worker log `failed webhook deliveries redelivered`), and the check appears.
7. Check that the first comment is created without a 403 (the `pull_requests: write` permission). The local fake
   enforces the declared permissions, but only real GitHub proves they are enough.
8. **Dashboard login (B7).** With `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` set, open
   `/api/v1/auth/github/login`, approve, and check that `GET /api/v1/me` lists the installation and `GET /api/v1/repos`
   the test repository. Then revoke the App's authorisation (GitHub → Settings → Applications → Authorized GitHub
   Apps) and wait 5 minutes: the next request answers `401`. B7 proved the OAuth, refresh and listing calls only
   against a fake built from GitHub's documentation.
9. **CI and outcomes (B8).** Give the test repository a workflow that runs its tests on pushes to the default branch
   and on PRs, and uploads a JUnit report as an artifact whose name contains `junit`, `test`, `report` or `result`
   (for Vitest: `--reporter=junit --outputFile=junit.xml`, then `actions/upload-artifact`). Then:
   - after a run completes, `ci_runs` has a row for it and `ci_tests` the report's cases (file paths relative to the
     repository, no messages or output). Re-run a failed job: the row's `attempt` goes up and its conclusion follows;
   - merge a PR AHAL analysed: `outcome_windows` gets a row with the merge commit and `closes_at` 14 days later;
   - the worker logs `outcome sweep` once a day; `ahal outcomes export --out o.jsonl` lists the window;
   - a later PR's report shows `estMinutesSaved` once at least 80 % of its test files have a duration.
   B8 proved the Actions calls (run, jobs, artifacts, the artifact redirect to storage) only against a fake built from
   GitHub's documentation, so this step is the first check of real payloads and real artifact zips.

## 5. Behaviour reference

- **Supersede.** The API keeps the newest head per PR in Redis (`ahal:latest:<repoId>:<pr>`). It is updated by a
  compare-and-set on `pull_request.updated_at` (as an instant), so an out-of-order older delivery cannot roll it
  back. A newer head removes the older waiting job. A running job checks the key before every GitHub write. A head
  superseded mid-run closes its own check `skipped` and posts no report.
  - `updated_at` has one-second precision. Two different heads with the same timestamp mark the key **ambiguous**:
    both jobs run, and before each write they ask GitHub for the PR's current head (`GET /pulls/{n}`).
  - Closing a PR sets the key to `closed`: nothing more is posted until it is reopened. Stored PR state follows
    GitHub's `updated_at`, so a late job cannot reopen a closed PR or move its head back.
- **Comment identity.** AHAL looks for the stored comment ID first, then for the hidden marker `<!-- ahal:report -->`
  in comments **this App wrote** (a person pasting the marker changes nothing), so a lost ID never creates a second
  comment. A per-PR lock keeps two jobs of one PR from both creating it. When a later push drops below the
  threshold, the earlier comment is replaced by a short "risk is now below the threshold" note.
- **Redelivery.** GitHub does not retry a failed delivery by itself. Every 5 minutes one worker lists the App's
  recent deliveries and redelivers events whose every attempt failed with a 5xx or no answer (at most 5 attempts,
  within 6 hours). A `400` or `401` is final.
- **Never fail the build.** The check is `neutral`. The exception is `required_high` mode with High risk, which gives
  `action_required` with an **Acknowledge** button: a click by someone with write access makes it `neutral` and
  writes `audit_log`, once. An internal error completes the check `neutral` with a short note; a check is never left
  `in_progress`.
- **Base index.** The first PR on a base commit indexes it and stores the snapshot (graph facts only, no source
  text); later PRs on that base, in any worker, load it. A structural snapshot (no SCIP) is not reused for a SCIP run.
- **Budget.** Past the repository's monthly compute minutes (`RepoSettings.budget`), analyses run structural-only (no
  SCIP) with status `over_budget`.
- **CI ingestion (B8).** `workflow_run.completed` enqueues `ingest-ci` per run attempt. The worker stores a run only
  when it is on the default branch (not a PR event) or on the head of a PR AHAL knows; others are acknowledged and
  dropped. A failed artifact download still stores the run (without test durations). A later attempt replaces an earlier one. Report artifacts are downloaded in memory (≤ 25 MB per run,
  ≤ 100 MB unzipped, ≤ 50 XML files, 60 s); the installation token is never sent to the storage redirect. Expired
  artifacts (`410`) are recorded as `expired`, not retried. Logs are never fetched.
- **Outcome windows (B8).** A merged PR's latest prediction gets a 14-day window (PRs into the default branch only).
  A daily sweep (one worker, Redis lock) re-links open windows and closes due ones, 6 hours after the 14 days, once
  the mined history covers them; if history is behind GitHub's default branch, it enqueues mining up to the branch
  head first. Windows still open 72 hours after they were due are logged at error level with
  `alert: outcome_completeness` (the Prometheus rule is B9).
- **Uninstall.** The repository mirrors are deleted at once. The installation is marked deleted and its stored data is
  due for deletion in 30 days (the deletion job is B9). Removing a repository from the App also deletes its mirror.
  Suspend and unsuspend pause and resume analysis.
