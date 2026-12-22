# Rotate secrets

All secrets live in the platform's secret store (`fly secrets`), never in git or logs. Rotate on a schedule (90 days)
and at once after a suspected leak. Each rotation restarts the machines of the app it changes.

## A scan or push protection found a key

CI's `secret scan (gitleaks)` job, `pnpm security:secrets` and GitHub push protection look for credentials.
1. Treat a real key as leaked, even on a branch or in a later-deleted file: the repository is public. **Rotate it first**
   (sections below), then clean up. Rewriting history does not undo a leak.
2. Remove it from the code and read it from the environment. The scan covers history, so it keeps failing on the old
   commit: add that finding's fingerprint to `.gitleaksignore` with the comment `revoked <date>`.
3. A false positive: add its fingerprint with the reason. Never exclude a whole path or rule.
4. Check the provider's access log for use of the key since the commit's date.

## GitHub App private key (`GITHUB_APP_PRIVATE_KEY_PATH`, worker)

1. GitHub → the App's settings → *Private keys* → **Generate a private key** (GitHub allows several at once).
2. Replace the worker's file secret (`fly.worker.toml` mounts the `GITHUB_APP_PRIVATE_KEY` secret, base64-encoded,
   at `GITHUB_APP_PRIVATE_KEY_PATH`) and restart the machines:
   `fly secrets set -a <worker app> GITHUB_APP_PRIVATE_KEY="$(base64 -w0 new-key.pem)"`, then delete `new-key.pem`
   locally.
3. Watch a PR check complete (the worker mints installation tokens with the new key).
4. Delete the old key in the App settings. Installation tokens minted with it expire within an hour.

## Webhook secret (`GITHUB_WEBHOOK_SECRET`, API)

GitHub signs with one secret at a time, so there is a short window where deliveries fail the signature check (401):
1. Generate a new secret (`openssl rand -hex 32`).
2. Set it in the App settings (*Webhook secret*) and immediately `fly secrets set -a <api app> GITHUB_WEBHOOK_SECRET=…`.
3. Redeliver every delivery that failed in between from the App's *Advanced* → *Recent deliveries*. The worker's
   redelivery sweep does not cover them: it retries only deliveries AHAL answered with 5xx or not at all (last 6 h),
   and these were answered 401.

## OAuth client secret (`GITHUB_CLIENT_SECRET`, API)

GitHub keeps two client secrets: generate a new one, `fly secrets set` it, then delete the old one in the App settings.
Signed-in users keep their sessions; their GitHub tokens refresh with the new secret.

## Session secret (`SESSION_SECRET`, API)

Changing it signs every user out (cookies and stored GitHub tokens are tied to it): do it only after a leak, then
announce it. `fly secrets set -a <api app> SESSION_SECRET="$(openssl rand -hex 32)"`.

## Metrics token (`METRICS_TOKEN`, API and worker)

Set the new token on both apps and in the Prometheus scrape config together; scrapes 404 until both match.
