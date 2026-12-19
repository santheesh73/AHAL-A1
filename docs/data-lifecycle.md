# Data lifecycle

What AHAL keeps, for how long, and how it is deleted (B9, [ADR 0019](adr/0019-data-lifecycle.md)). The database
never stores source text: only symbols, paths, SHAs, numbers, PR metadata and CI identifiers/conclusions. Source does
exist on worker disks, as bare git mirrors of each installed repository (`AHAL_WORKDIR/repos/<repoId>.git`) and
short-lived job worktrees; see "Deletion" for how mirrors go.

## Retention (per installation, applied daily by the worker)

| Data | Tables | Kept | Why |
| --- | --- | --- | --- |
| Code graphs | `graph_snapshots` (+ `symbols`, `edges`), `prediction_graphs` | 12 months | Rebuilt on demand from git; a snapshot a newer delta still builds on is kept |
| CI data | `ci_runs` (+ `ci_jobs`, `ci_tests`) | 12 months (by completion) | Test durations and outcomes for recent calibration |
| Uploaded coverage (B11) | `coverage_uploads` (+ `coverage_entries`) | 12 months (by upload) | Paths and line numbers only; a prediction uses the newest upload at or before its base commit |
| Predictions and outcomes | `predictions`, `analyses`, `dismissals`, `outcome_windows` (+ `outcomes`), their `object_index` entries | 24 months | Calibration (B10) and the dashboard's accuracy trends |
| Mined history | `commits`, `commit_files`, `cochange_pairs`, `bug_links`, `history_state` | While installed | Derived from the repository's own git history and needed for SZZ and co-change; re-mined on demand |
| Repository settings, PR rows, usage | `repos`, `pull_requests`, `repo_usage` | While installed | Needed to serve the App |
| Backtest runs | `backtest_runs` | While installed | Small; evaluation evidence |

Not per installation: `users` and `sessions` (people who signed in to the dashboard; sessions expire), `audit_log`
(settings changes and acknowledgements), `lifecycle_runs` (job bookkeeping).

## Deletion

| Trigger | When |
| --- | --- |
| App uninstalled (`installation.deleted`) | 30 days later (daily sweep); a reinstall before then cancels it |
| Verified customer request | At once: `ahal data delete --installation … --confirm` ([runbook](runbooks/data-deletion.md)) |

Deleted, in one transaction: the tenant schema (every table above), the installation's `object_index` rows, and
`audit_log` entries about its repositories. Then, outside Postgres:

- **dead letters** of the installation are dropped (sweep and CLI);
- **repository mirrors**: every worker removes its own mirrors of retired repositories (purged, or uninstalled and
  awaiting purge) on its hourly tick, so within an hour on every machine. Job worktrees are removed after each job.

Kept: a tombstone row in `installations` (IDs, deleted-at, purged-at and row counts per table; the account login is
replaced by `[deleted]`), cleared if the App is reinstalled; and an append-only `installation_purges` row (IDs,
dates, repository IDs, counts) that a reinstall never clears. Both the sweep and `ahal data delete` emit a
`deletion_confirmation` line with the counts (the confirmation email hook only logs; there is no email service).
Backups age out within the 7-day PITR window; a restore re-applies later deletions from the `deletion_confirmation`
lines, which live in the log store, not in the restored database ([runbook](runbooks/restore-backup.md)).

## Sent to third parties

| Data | To | When |
| --- | --- | --- |
| Computed report facts (score, term explanations, top-10 symbol names and paths, counts, warning codes) | Groq, `GROQ_API_URL` | Only with `LLM_PROVIDER=groq` and the repository's `llmSummary` on (default off); see [security review](security-review.md) |

Calibration (B10) reads only numbers: per-PR term values, scores and outcome labels. `calibration_runs` holds weights,
reliability bins and counts, plus repository names for per-repository weights; no PR or person data.

## Not covered yet (owner decisions)

- Deleting a person's `users` row and sessions on their own request (GDPR-style subject request): today by hand.
- An email service for the deletion confirmation.
