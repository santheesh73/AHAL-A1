# Data deletion request

Policy (ADR 0019, `docs/data-lifecycle.md`): an installation's data is deleted 30 days after the App is uninstalled,
or at once on a verified request. Deletion drops the tenant schema and the installation's public rows (object index,
audit entries about its repositories) and keeps a tombstone (IDs, dates, row counts; no names or content).
**Irreversible.** Production deletions need the owner's go-ahead.

## On request

1. Verify the requester is an owner/admin of the GitHub account the installation belongs to (reply from the account's
   verified address, or a GitHub issue opened by an org owner). Record the request.
2. Ask them to uninstall the App first (GitHub → Settings → Applications). If they cannot, use `--even-if-installed`,
   which also stops AHAL serving the installation.
3. Delete:

   ```bash
   ahal data delete --installation <inst_… | GitHub installation id> --confirm [--even-if-installed]
   ```

   It needs `DATABASE_URL` and `REDIS_URL`, prints the tombstone (installation, deleted at, purged at, rows deleted
   per table, repository IDs) and writes a `deletion_confirmation` JSON line to stderr. **Keep that line** in the
   ticket and the log store: restores re-apply deletions from it. It also drops the installation's dead letters;
   each worker removes its repository mirrors within the hour.
4. Send the confirmation with the tombstone's counts (there is no email service yet — send it by hand).
5. If you used `--even-if-installed`, ask the customer to uninstall the App too: until then its webhooks still
   arrive and are skipped.
6. Backups expire within 7 days (PITR window); say so in the confirmation. After a restore, re-apply deletions
   ([restore-backup.md](restore-backup.md)).

## Automatic (uninstall + 30 days)

The worker's daily lifecycle sweep purges every due installation and logs `deletion_confirmation`; alert
`RetentionOrDeletionStale` fires when it has not succeeded for 36 h. A reinstall before the purge cancels it.
