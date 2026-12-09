# ADR 0018 — Outcome tracker: CI ingestion, 14-day windows that close only on complete history, a daily sweep

- Status: accepted (B8, 2026-12-09)
- Deciders: backend agent; owner approved the B8 plan (no new App permission, no contract schema change, local proof
  instead of staging)

## Context

B10 calibrates the risk weights against what actually happened to predicted PRs (FR-22, FR-23). That needs, per
prediction:

- CI results on the predicted head and on the default branch after the merge;
- reverts, hotfixes and SZZ-attributed fixes of the PR's commits within 14 days of the merge (B3 already mines these
  as `bug_links`);
- dismissals (B7 already stores them).

It also needs CI test durations, so `tests.estMinutesSaved` (E10) and E07 `ciMinutesSaved` stop being always `null`.

Constraints: no source text stored, nothing guessed (hard rule 2), history for a prediction must predate its base
(hard rule 5), core stays pure, and the App keeps its B6 permissions (`actions: read` already covers runs, jobs and
artifacts).

## Decisions

### 1. Ingest CI from `workflow_run.completed`, per attempt, in memory

- S01 enqueues `ingest-ci` with job ID `ci.<repo>.<run>.<attempt>`: a re-run is a new attempt with the same run ID,
  and BullMQ would otherwise drop it as a duplicate of the completed job.
- The worker reads the run, the jobs of its attempt and its artifacts with the installation token. A run is stored only
  when it is on the default branch (not a `pull_request*` event) or on the head of a PR AHAL knows: a head it
  analysed, the PR's current head, or a PR GitHub lists for the run. The PR's head is known once its webhook is
  synced, before the analysis starts, so a fast workflow that completes first is kept. Every other run is acknowledged
  and dropped.
- The latest attempt replaces an earlier one; an older or equal attempt delivered late is `stale`.
- Artifacts whose names look like reports (`junit|xunit|test|report|result`) are downloaded **in memory** under
  limits (25 MB downloaded, 100 MB unzipped, 50 XML files, 60 s, 100k cases per run). Nothing is written to disk.
- The artifact URL redirects to storage. The client follows at most 3 redirects, https only (a loopback fake may use
  http), and sends the token **only to the API's origin**. The B8 integration test serves the zip from a second origin
  and asserts that no `Authorization` header reaches it.
- `404`/`410` (deleted run, expired artifact) is recorded (`tests_status = expired`) and not retried. Reading the run,
  its jobs and its artifact list retries on `429`/`5xx` (B6's `isRetryable`). A failed or timed-out **artifact
  download** never drops the run: it is stored with its conclusion and jobs, and `tests_status` `error` or
  `too_large`.
- Artifacts named like JUnit/xUnit are read first. One too big for the remaining budget is skipped on its own, so a
  large HTML report does not hide a small JUnit one.
- **Stored per test case:** file (repository-relative: runner prefixes such as `/home/runner/work/<r>/<r>/` are
  stripped), suite, name, status and duration. **No messages, output or stack traces**, which can quote source.

### 2. An in-house strict zip and XML reader instead of `fast-xml-parser`

The plan named `fast-xml-parser` as a dependency-free parser. Version 5.12.1 has six runtime dependencies, so it was
dropped. `@ahal/outcomes` has a small reader instead:

- **zip:** central directory only, stored and deflated entries, entry count and total size checked before inflating,
  `inflateRawSync` with `maxOutputLength`;
- **XML:** elements and attributes only. A DOCTYPE is rejected, as is any entity other than the five predefined ones
  and numeric references. Tag scanning is quote-aware.

No new dependency was added in B8.

### 3. One window per merged PR, for its final prediction

- On `pull_request.closed` with `merged`, the merge commit SHA (40 hex, merged PRs only) is stored on the PR, and
  `track-outcomes` is enqueued for the PR's best prediction: the one whose head equals the PR's final head, else the
  latest.
- The window is `[merged_at, merged_at + 14 days)`. A PR without a prediction, closed without a merge, merged into a
  branch other than the default (its merge commit is never on the mined line), or merged before B8 stored merge
  commits has no window. Superseded predictions of the same PR have none: the final one represents the merged code (`head_matches`
  records whether it was for the merged head).
- A window opened for one prediction is moved to a better one while open. A closed window is final.

### 4. Linking rules (pure, `link.ts`)

- `ci_fail` / `pr_head`: runs on the predicted head whose stored attempt concluded `failure` or `timed_out`.
- `ci_fail` / `post_merge`: failed default-branch runs on the merge commit (position 0) or the next 10 mined
  default-branch commits before `closes_at`, with the position in `detail`. **Observed, not claimed caused**; B10
  decides their weight.
- `revert` / `hotfix` / `szz`: B3 bug links whose inducing commit is the merge commit or a commit B3 attributed to
  the PR (`commits.pr_number` from `(#n)`, or the SZZ PR cache), with `known_at` in `[merged_at, closes_at)`. One
  outcome per method and fix commit. Nothing beyond B3's attribution is inferred.

`track-outcomes` is idempotent: it re-derives a window's outcomes from stored facts and replaces them. The saving
transaction first locks the window's row, then re-reads the facts, links and saves, so two jobs of one window (merge,
sweep, re-run) are serialised and an older read cannot overwrite or close on a newer result.

### 5. Close only on complete history; CI is not a closing condition

A window closes at or after `closes_at` + 6 hours (`CI_SETTLE_MS`: CI on the window's last commits has time to finish
and be ingested), and only when the mined history covers it:

- the mined history has a commit at or after `closes_at`; or
- the mined head equals GitHub's current default-branch head (nothing was pushed since), read with `contents: read`.

Otherwise it stays open with `pendingReason` `history_missing` or `history_behind`. When history is behind, the job
enqueues `mine-history` up to GitHub's head (same job ID as a push's, so it is not mined twice).

CI completeness is **not** a closing condition. `[skip ci]` commits, path-filtered workflows and repositories without
Actions make "all expected CI arrived" undecidable from GitHub's data; waiting for it would keep windows open forever.
Runs that arrive after a window closed do not change it. This is a known bias, accepted: CI normally completes within
the 6-hour settle period, and ingest does not take the window lock, so a run committed in the instant between the
facts read and the close is lost. A delayed artifact download cannot hold a run back (§1).

### 6. A daily sweep with a completeness check

- Every worker ticks hourly; one per interval wins a Redis lock (`ahal:lock:outcome-sweep`, 24 h), as B6's
  redelivery sweep does. A restart does not delay the next sweep. A failure in one installation is logged
  (`alert: outcome_sweep_failed`) and the others are still swept.
- It enqueues `track-outcomes` for every open window and for merged PRs that have a prediction but no window (a lost
  enqueue). The job ID key is the sweep's hour.
- **Completeness check:** windows not closed **72 hours** after `closes_at`, plus merged PRs with a prediction but no
  window. The normal path closes a window within two sweeps of `closes_at` + 6 h (a close attempt that finds history
  behind enqueues mining, the next sweep closes), so the grace exceeds two intervals plus the settle time and a
  healthy window is never reported. Merged PRs without a known merge commit (merged before B8) are counted
  separately and not alerted on. It sets the gauge `ahal_outcome_windows_overdue` and logs `alert: outcome_completeness` at error level
  when anything is found. `track-outcomes` counts closes in `ahal_outcome_windows_closed_total`.
- The worker has no `/metrics` endpoint until B9. Until then the metrics live in their own registry and the
  error-level log is the active alert. B9 adds the scrape and the rule `ahal_outcome_windows_overdue > 0 for 1h`.
- The check runs before the sweep's own jobs, so it reports the state the sweep found.

### 7. Durations → `estMinutesSaved` (core) and E07 `ciMinutesSaved` (API)

- `analyze-pr` loads each test file's median duration (sum of non-skipped cases per run, median over the latest 20
  parsed default-branch runs) from runs **completed before the base commit's time** (hard rule 5). Stored files
  match the report's test files exactly, else by a unique suffix at a `/` boundary.
- Core receives them as `TestSelectionConfig.durations`. `estMinutesSaved` is the sum of the unselected files'
  durations in minutes, rounded to 0.1, and `null` when fewer than 80% of the test files have a duration. Pure and
  deterministic. Golden fixtures have no durations, so their output is unchanged.
- E07 `ciMinutesSaved`: `null` until a run is ingested. Then `total` sums the window's `estMinutesSaved`, and
  `percentVsRunAll` = `total` ÷ (full-suite minutes × predictions), capped at 1. `enforced: false` until B11.
  Contract 1.5 documents this (wording only).

### 8. Export for calibration

`ahal outcomes export` writes one canonical-JSON line per window. The schema is `OutcomeExportLineSchema` (v1),
documented in `backend/adapters/outcomes/README.md`. Lines are ordered by installation, repository, `merged_at` and
prediction ID, so the same database gives byte-identical output.

## Consequences

- B10 can fit weights from closed windows with outcomes, dismissals and the prediction's term contributions.
- Windows depend on B3 mining keeping up. When it does not, they stay open and are reported, never closed on
  incomplete history.
- The real Actions payloads and artifact zips are unproven: the fake was built from GitHub's documentation.
  `github-app.md` §4 step 9 is the first real check.
- Post-merge CI failures are correlation. They are stored with their position, not attributed.

## Alternatives considered

- **`fast-xml-parser`:** rejected (six dependencies; see §2).
- **Close windows on a timer alone:** rejected. A window closed before history covers it would miss reverts and fixes
  and bias calibration towards "safe".
- **Wait for CI completeness:** rejected (§5).
- **A window per prediction (including superseded heads):** rejected. Only the merged code has outcomes; earlier heads
  would share them and double-count.
- **Fetch job logs to find failing tests:** rejected. Logs can quote source and are large; JUnit artifacts carry what
  is needed.
