# Rollback

## Application

```bash
fly releases -a <app>
fly deploy -a <app> --image <previous image ref>
```

Roll back the worker and the API to the same release. Jobs in flight are retried (BullMQ attempts); webhooks that
arrived meanwhile are queued in Redis and processed by the restored version.

## Migrations

Migrations are forward-only and backwards compatible (see [deploy.md](deploy.md)), so the previous version runs on the
new schema: do **not** reverse a migration during an incident. If a migration itself corrupted data, restore
([restore-backup.md](restore-backup.md)) instead.

## After

- `readyz` is 200; the alert that triggered the rollback resolves.
- Re-run any PR whose check failed during the bad release ([reprocess-pr.md](reprocess-pr.md)); dead letters from the
  window: [dead-letters.md](dead-letters.md).
