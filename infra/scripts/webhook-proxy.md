# Local GitHub webhooks with smee.io

GitHub cannot reach `localhost`, so local development uses a separate **dev GitHub App** whose webhook URL
points at a [smee.io](https://smee.io) channel; the smee client forwards each delivery to the local API
with its original headers and body, so signature verification works unchanged.

1. Open <https://smee.io/new> and copy the channel URL (e.g. `https://smee.io/AbC123`).
2. In the dev GitHub App settings set **Webhook URL** to that channel and **Webhook secret** to the value of
   `GITHUB_WEBHOOK_SECRET` in your `.env`.
3. Start the stack: `docker compose -f infra/docker-compose.yml up -d && pnpm db:migrate && pnpm be:dev`.
4. Forward deliveries (smee-client is not a repo dependency; run it ad hoc):

   ```bash
   npx smee-client --url https://smee.io/AbC123 --target http://localhost:4000/webhooks/github
   ```

5. Trigger an event (open a PR on a repo where the dev App is installed). The API logs
   `webhook accepted` (202) or `webhook ignored` (204); a bad secret gives `401 invalid_signature`.

Notes: anyone with the channel URL can read deliveries — use a dev App on test repos only. Re-deliver past
events from the App's **Advanced → Recent deliveries** page. Enqueueing and deduplication arrive in B6.
