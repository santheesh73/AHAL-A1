#!/usr/bin/env bash
# F5 local "go live" stack: a throwaway Postgres 16 + Redis, the contract's seeded mock world
# (`pnpm db:seed:mock-world`), the backend's fake GitHub (dev sign-in as the mock user) and the real API.
#
#   frontend/scripts/live-stack.sh            # foreground; Ctrl-C stops everything it started
#   VITE_API_MODE=live pnpm --filter @ahal/web dev    # then sign in at http://localhost:5173
#   pnpm --filter @ahal/web e2e:live          # or run the live Playwright suite against it
#
# Uses Docker's infra/docker-compose.yml when Docker is up; otherwise local postgres/redis binaries
# (initdb as the `postgres` user when run as root). Data lives in $AHAL_LIVE_DIR (default: a temp dir)
# and is reseeded on every start. Dev only: never point it at real data.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LIVE_DIR="${AHAL_LIVE_DIR:-$(mktemp -d -t ahal-live-XXXXXX)}"
PG_PORT="${AHAL_LIVE_PG_PORT:-54329}"
REDIS_PORT="${AHAL_LIVE_REDIS_PORT:-63799}"
API_PORT="${API_PORT:-4000}"
GH_PORT="${FAKE_GITHUB_PORT:-4010}"
WEB_ORIGIN="${WEB_ORIGIN:-http://localhost:5173}"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"

PIDS=()
STOP_PG=""
cleanup() {
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  if [[ -n "$STOP_PG" ]]; then eval "$STOP_PG" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT INT TERM

log() { printf '[live-stack] %s\n' "$*"; }
wait_for() { # url, name
  for _ in $(seq 1 120); do curl -fsS "$1" >/dev/null 2>&1 && return 0; sleep 0.5; done
  log "$2 did not come up ($1)"; return 1
}

mkdir -p "$LIVE_DIR"
if docker info >/dev/null 2>&1; then
  log "Docker is up: using infra/docker-compose.yml (postgres :5432, redis :6379)"
  docker compose -f "$ROOT/infra/docker-compose.yml" up -d postgres redis
  DATABASE_URL="postgres://ahal:ahal@localhost:5432/ahal"
  REDIS_URL="redis://localhost:6379"
else
  log "Docker is down: local Postgres :$PG_PORT and Redis :$REDIS_PORT in $LIVE_DIR"
  as_pg=()
  PG_DIR="${AHAL_LIVE_PG_DIR:-$LIVE_DIR/pg}"
  if [[ "$(id -u)" == "0" ]]; then
    # initdb refuses root: run Postgres as `postgres`, in a folder of its own that it can reach.
    as_pg=(runuser -u postgres --)
    PG_DIR="${AHAL_LIVE_PG_DIR:-$(getent passwd postgres | cut -d: -f6)/ahal-live}"
    mkdir -p "$PG_DIR" && chown postgres "$PG_DIR" && chmod 700 "$PG_DIR"
  fi
  if [[ ! -f "$PG_DIR/data/PG_VERSION" ]]; then
    "${as_pg[@]}" "$PG_BIN/initdb" -D "$PG_DIR/data" -U ahal --auth=trust >/dev/null
  fi
  "${as_pg[@]}" "$PG_BIN/pg_ctl" -D "$PG_DIR/data" -l "$PG_DIR/pg.log" -o "-p $PG_PORT -k $PG_DIR" -w start >/dev/null
  STOP_PG="${as_pg[*]} $PG_BIN/pg_ctl -D $PG_DIR/data -m fast stop"
  "$PG_BIN/psql" -h localhost -p "$PG_PORT" -U ahal -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='ahal'" | grep -q 1 \
    || "$PG_BIN/createdb" -h localhost -p "$PG_PORT" -U ahal ahal
  redis-server --port "$REDIS_PORT" --save '' --appendonly no --dir "$LIVE_DIR" >"$LIVE_DIR/redis.log" 2>&1 &
  PIDS+=($!)
  DATABASE_URL="postgres://ahal@localhost:$PG_PORT/ahal"
  REDIS_URL="redis://localhost:$REDIS_PORT"
fi

export NODE_ENV=development LOG_LEVEL="${LOG_LEVEL:-warn}" DATABASE_URL REDIS_URL API_PORT WEB_ORIGIN
export SESSION_SECRET="${SESSION_SECRET:-$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')}"
export GITHUB_WEBHOOK_SECRET="${GITHUB_WEBHOOK_SECRET:-dev-webhook-secret}"
export GITHUB_CLIENT_ID=dev-client GITHUB_CLIENT_SECRET=dev-secret
export GITHUB_OAUTH_URL="http://localhost:$GH_PORT" GITHUB_API_URL="http://localhost:$GH_PORT"
export FAKE_GITHUB_PORT="$GH_PORT" API_ORIGIN="http://localhost:$API_PORT"

cd "$ROOT"
log "seeding the mock world"
pnpm --silent db:seed:mock-world

log "fake GitHub on :$GH_PORT"
pnpm --silent --filter @ahal/api dev:fake-github >"$LIVE_DIR/fake-github.log" 2>&1 &
PIDS+=($!)

log "API on :$API_PORT (WEB_ORIGIN $WEB_ORIGIN)"
(cd backend/apps/api && exec pnpm exec tsx --conditions=@ahal/source --import "$ROOT/frontend/scripts/ipv4-listen.mjs" src/server.ts) >"$LIVE_DIR/api.log" 2>&1 &
PIDS+=($!)

wait_for "http://localhost:$API_PORT/healthz" API
log "ready: API http://localhost:$API_PORT, logs in $LIVE_DIR (Ctrl-C to stop)"
if [[ -n "${AHAL_LIVE_READY_FILE:-}" ]]; then echo ok >"$AHAL_LIVE_READY_FILE"; fi
wait
