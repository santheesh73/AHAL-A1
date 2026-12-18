# Alerts

Rules: `infra/alerts/ahal.rules.yml` (tested by `pnpm alerts:check`). Dashboard: `infra/dashboards/ahal-overview.json`.
`page` alerts need action now; `ticket` alerts within a working day.

## CheckLatencyP95High

PR checks take longer than 90 s at p95 for 15 minutes (NFR-01).
1. Grafana: is `analyze-pr` waiting growing (capacity) or is one stage slow (`ahal_analysis_stage_seconds`)?
2. Capacity: `fly scale count <n+2> -a <worker app>`. Slots needed ≈ peak checks/s × 2 × mean analysis seconds.
3. One slow stage: `fetch` → GitHub or network; `head_index` / `base_index` → a large repository (check logs by
   `repoId`); `publish` → GitHub API rate limits.

## AnalyzeQueueBacklog

More than 200 `analyze-pr` jobs waiting for 10 minutes. Scale workers (above). If workers are idle while jobs wait,
check Redis (`readyz`) and the worker logs for a crash loop.

## JobErrorRateHigh

More than 5 % of a queue's jobs fail. Read the worker logs by `queue` for the common error; see
[dead-letters.md](dead-letters.md). Outages of GitHub or Postgres show up here first.

## JobsDeadLettered

A job failed for good. [dead-letters.md](dead-letters.md).

## ApiErrorRateHigh

More than 1 % of API responses are 5xx (NFR-06, inferred). Check `readyz` (Postgres, Redis), then the API logs for
`unhandled error`. After a deploy: [rollback.md](rollback.md).

## ApiLatencyP95High

Dashboard API p95 above 500 ms (NFR-06, inferred). Look for one slow route in Grafana; Postgres load (slow queries,
connections); the GitHub permission cache (Redis) being cold or down.

## OutcomeWindowsOverdue

Outcome windows were not closed in time (B8 completeness). The worker logs `alert: outcome_completeness` with the
predictions; usually CI ingestion or history mining is behind for one repository.

## RetentionOrDeletionStale

No successful deletion or retention run for 36 h (or none recorded at all). Worker logs: `alert: lifecycle_failed`
names the installation and the error. Fix, then wait for the next hourly attempt (the daily lock expires) or delete
the Redis key `ahal:lock:lifecycle-sweep` to run it at the next tick.

## TargetDown

Prometheus cannot scrape an API or worker machine for 5 minutes. `fly status -a <app>`; machine health checks
(`/readyz` for the API, `/healthz` on 9465 for workers); restart the machine if it is wedged.
