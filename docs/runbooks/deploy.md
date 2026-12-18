# Deploy

AHAL ships as two images (`infra/docker/Dockerfile.api`, `Dockerfile.worker`) deployed with Fly
(`infra/fly/fly.api.toml`, `fly.worker.toml`). **Staging and production deploys need the owner's go-ahead**; the
`deploy.yml` workflow stays a placeholder until then.

## Before

1. `main` is green: `pnpm run ci`, `pnpm test:int`, `pnpm alerts:check`, `pnpm audit --prod --audit-level high`.
2. Read the diff of `backend/adapters/db/migrations/` and `tenant-migrations/`: every migration must be backwards
   compatible with the version still running (add columns with defaults; never drop or rename in the same release).
3. Secrets are set (`fly secrets list -a <app>`): see the headers of the two `fly.*.toml` files.

## Steps

```bash
fly deploy -c infra/fly/fly.api.toml
```

The API's `release_command` runs `@ahal/db`'s migrator before the new machines start: public migrations, then every
existing tenant schema (`migrateAllTenants`). A failing migration aborts the deploy and leaves the old version running.

```bash
fly deploy -c infra/fly/fly.worker.toml
```

Workers drain gracefully on SIGTERM (30 s): running jobs finish or are retried by BullMQ on another worker.

## After (smoke)

```bash
curl -fsS https://<api host>/healthz
curl -fsS https://<api host>/readyz
```

- `readyz` answers 200 with `postgres: ok, redis: ok`.
- Open a PR on the staging test repository; the AHAL check completes within 90 s.
- Grafana "AHAL overview": no new errors, queue depth back to normal within 10 minutes.

If any of this fails: [rollback.md](rollback.md).
