# ADR 0019 — Data lifecycle: tombstoned tenant purge, batched retention, a daily locked sweep

- Status: accepted (B9, 2026-12-10)
- Deciders: backend agent; owner approved the deletion semantics and retention periods in the B9 plan

## Context

B9 needs deletion on uninstall (+30 days) or on request, with a confirmation hook, and retention: 12 months for graphs
and CI data, 24 months for predictions and outcomes (kickoff B9). Data is split into one Postgres schema per
installation (ADR 0010) plus a few public tables. Deleting is irreversible, and a reinstall can race it.

## Decisions

1. **Purge = drop the tenant schema, in one transaction with a row lock.** `purgeInstallation` locks the installation
   row (`FOR UPDATE`), re-checks that it is still uninstalled and due, counts rows per tenant table, drops the schema,
   deletes the installation's public `object_index` rows and the `audit_log` entries whose target is one of its
   repositories, and writes the tombstone. A reinstall that took the row first wins (the re-check fails); one that
   comes after creates a fresh schema (`registerInstallation` clears `purged_at`).
2. **Tombstone, not deletion, of the installation row**: IDs, `deleted_at`, `purged_at`, `purge_counts`; the login is
   replaced by `[deleted]` and the account type cleared. It proves what was deleted and when without keeping names.
3. **Sessions and users are not purged with an installation.** They belong to people, not installations, hold no
   installation data, and dashboard access is re-checked against GitHub (B7), so a purged installation disappears from
   the dashboard at once. A person's own deletion request is handled separately (an owner decision, by hand today).
4. **Retention runs per tenant in batches of 5,000 (20 for graph snapshots, which cascade to their symbols and edges), each batch its own transaction** (short locks, small WAL bursts), predictions first (24 months,
   with their analyses, dismissals, outcome windows, graphs and object-index entries), then graphs and CI (12
   months). A graph snapshot that a newer delta builds on is never deleted. Mined history is kept while installed: it
   is derived from the repository's git and re-mined on demand.
5. **One daily sweep under a Redis lock** (the B8 pattern): every worker ticks hourly, the lock elects one per day;
   deletion then retention; a failing tenant logs `alert: lifecycle_failed` and the rest continue. Each run is recorded
   in `lifecycle_runs`, and `ahal_lifecycle_last_success_timestamp_seconds` (seeded from that table at start) feeds
   the `RetentionOrDeletionStale` alert.
6. **The confirmation hook is an interface** (`DeletionNotifier`); the default logs `deletion_confirmation`. No email
   service (a paid service needs the owner's go-ahead).
7. **Operator deletion is a CLI, not an HTTP endpoint** (`ahal data delete --installation … --confirm`), refusing an
   installation still installed unless `--even-if-installed`.

8. **What lives outside Postgres goes too** (B9 review). The purge drops the installation's dead letters (whose
   payloads never carry PR display fields); every worker removes its own mirrors of retired repositories on each
   hourly tick (`retiredRepoIds`: purged or uninstalled, minus any a live installation has), since mirrors live on
   each machine's disk. An append-only `installation_purges` row (IDs, dates, repository IDs, counts) survives a
   reinstall, which clears the tombstone. Jobs of uninstalled or deleted installations are skipped, not retried, so
   `--even-if-installed` does not page anyone while the App is still installed.

Also in B9: the release command now migrates every existing tenant schema (`migrateAllTenants`); before, tenant
migrations ran only when a tenant was created, so `0006_llm_usage` would never have reached existing tenants.

## Consequences

- Deletion covers the database, dead letters and (within an hour) every worker's mirrors, and is provable from the
  tombstone, `installation_purges` and the `deletion_confirmation` lines; backups expire within the PITR window.
- Retention keeps tables bounded without long transactions.
- Open: per-person deletion requests and an email service (owner decisions).
