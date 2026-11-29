#!/usr/bin/env bash
# Applies database migrations to DATABASE_URL.
#   - In the repo (development / CI): runs `pnpm db:migrate` after waiting for Postgres.
#   - In the api image: runs the compiled migrator shipped with @ahal/db.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f /app/node_modules/@ahal/db/dist/bin/migrate.js ]]; then
  exec node /app/node_modules/@ahal/db/dist/bin/migrate.js
fi
"$here/wait-for-deps.sh" "${WAIT_TIMEOUT:-60}"
cd "$here/../.."
exec pnpm db:migrate
