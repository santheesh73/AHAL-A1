# Restore a backup

Production Postgres has daily backups with 7-day point-in-time recovery (implementation plan §10). Redis holds only
queues, dedupe keys and caches: losing it loses in-flight jobs (re-run them) but no customer data.

## Steps

1. **Stop writers**: `fly scale count 0 -a <worker app>`; put the API in maintenance (`fly scale count 0 -a <api app>`
   or point the hostname at a static page). GitHub keeps failed webhook deliveries for redelivery (it does not retry them by itself).
2. **Restore** into a *new* database (never over the old one): the provider's PITR to the chosen time, or
   `pg_restore --no-owner --dbname "$NEW_URL" backup.dump`.
3. **Migrate** the restored database to the running version (public migrations and every tenant schema):
   `DATABASE_URL="$NEW_URL" pnpm db:migrate` from a checkout of the running version (over `fly proxy`), or
   `fly ssh console -a <api app> -C 'node node_modules/@ahal/db/dist/bin/migrate.js'` once `DATABASE_URL` points at
   it.
4. **Check** it: `SELECT count(*) FROM installations WHERE deleted_at IS NULL;` matches expectations; spot-check a
   tenant's latest predictions.
5. **Switch**: `fly secrets set DATABASE_URL="$NEW_URL"` on both apps; scale the API and workers back up.
6. **Catch up**: webhooks that got no answer or a 5xx in the last 6 hours are redelivered by the worker's sweep;
   older ones from the App settings (*Advanced* → *Recent deliveries*). Re-run open PRs whose checks are stale
   ([reprocess-pr.md](reprocess-pr.md)).

## Data deletion after a restore

A restore can bring back data that was deleted after the backup was taken. Before switching, re-apply deletions done
since the restore point: every `deletion_confirmation` line newer than the restore point (the log store and the
deletion tickets, which outlive the database; `installation_purges` in the restored database only lists purges up to
the restore point) → `ahal data delete --installation <id> --confirm --even-if-installed` on the restored database.
