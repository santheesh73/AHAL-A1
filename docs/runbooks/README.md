# Runbooks

Operator procedures for the AHAL API and worker (B9). Each alert in `infra/alerts/ahal.rules.yml` links a section of
[alerts.md](alerts.md).

| Runbook | When |
| --- | --- |
| [deploy.md](deploy.md) | Shipping a new version to staging or production |
| [rollback.md](rollback.md) | A deploy made things worse |
| [rotate-secrets.md](rotate-secrets.md) | Rotating the GitHub App private key, webhook secret, OAuth client secret, session secret or metrics token |
| [restore-backup.md](restore-backup.md) | Restoring Postgres from a backup or a point in time |
| [reprocess-pr.md](reprocess-pr.md) | A PR's check is missing, stuck or wrong |
| [dead-letters.md](dead-letters.md) | Jobs were dead-lettered |
| [data-deletion.md](data-deletion.md) | A customer asks for their data to be deleted |
| [alerts.md](alerts.md) | An alert fired |

**Ground rules.**
- Never paste a secret into a ticket, chat or log; use `fly secrets set` (or the platform's secret store).
- `ahal` below is the operator CLI, run from a checkout (`pnpm i && pnpm build`, then
  `node backend/apps/cli/dist/bin.js`). It is not in the deployed images. Point it at the target environment over a
  private tunnel: `fly proxy 15432:5432 -a <postgres app>` and `fly proxy 16379:6379 -a <redis app>`, then
  `DATABASE_URL=postgres://…@localhost:15432/… REDIS_URL=redis://…@localhost:16379`.
- Production changes (deploys, data deletion, restores) need the owner's go-ahead.
