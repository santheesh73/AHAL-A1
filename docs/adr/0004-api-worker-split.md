# ADR 0004 — Separate api and worker processes over BullMQ

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

Analysing a PR can take tens of seconds (checkout, indexing, traversal); GitHub expects webhook responses within 10 s (Contract.md S01 targets 2 s). A newer push must cancel the older analysis, and failures must retry.

## Decision

Two processes: `@ahal/api` (Fastify) validates, authenticates, enqueues and reads; `@ahal/worker` runs every analysis job from BullMQ queues on Redis 7 (`analyze-pr`, `backfill-repo`, `mine-history`, `index-commit`, `ingest-ci`, `track-outcomes`). Jobs retry 5 times with exponential backoff; `analyze-pr` job IDs are `repo + PR` so a new push replaces the old job.

**Alternative rejected:** Running analysis inside HTTP handlers, which ties latency to the slowest repo and has no retries or cancellation.

## Consequences

- HTTP latency is isolated from analysis cost; the worker scales on queue depth.
- Redis holds only queues and short-lived locks — never a source of truth.
- Two deployables and an extra dependency (Redis) to operate.
