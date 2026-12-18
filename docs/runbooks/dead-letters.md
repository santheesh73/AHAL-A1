# Dead letters

A job is dead-lettered (queue `ahal-dead-letter`, alert `JobsDeadLettered`) when it failed for the last time:

- `reason=exhausted`: every attempt threw (5 for most queues), including a payload that fails its schema;
- `reason=unrecoverable`: BullMQ gave up on its own, e.g. a job that stalled too often (a worker crashed or was
  OOM-killed mid-job);
- `reason=failed_result`: the processor gave up and reported `failed` (for `analyze-pr` it already completed its
  check `neutral` with a note).

Payloads never hold source. PR display fields (title, author, URL) are stripped; installation events keep the
account login and repository names a retry needs. A purge drops the installation's dead letters.

Jobs of uninstalled or deleted installations are skipped, never dead-lettered.

```bash
ahal dlq list [--limit 100]        # id, queue, job id, reason, attempts, failed at, error (500 chars)
ahal dlq retry <id>                # re-enqueue on its queue under a new job ID, then remove it
ahal dlq drop <id>                 # remove without re-running
```

## Triage

1. Group by `queue` and `error`. One error repeated across tenants is a bug or an outage (GitHub, Postgres): fix or
   wait, then retry.
2. `reason=exhausted` with a schema (Zod) error: the payload is invalid; a retry fails the same way, so drop it and
   find the producer.
3. `analyze-pr`, `reason=failed_result`, error `the analysis ran out of time for this push`: the repository is too
   large for the deadline (`ANALYSIS_DEADLINE_MS`); the worker log line names the stage. Check its size and stage
   timings before retrying.
4. `analyze-pr`, `reason=unrecoverable` (stalled): the job never finished, so **its check run may still be
   `in_progress`** on GitHub (a known gap, see `docs/security-review.md` F-9). Run `ahal reprocess` for the PR
   (runbook `reprocess-pr.md`), which completes a fresh check, or ask the customer to push again.
5. Retry, then watch the job's queue in Grafana; drop what cannot succeed. Dead letters are kept until dropped.
