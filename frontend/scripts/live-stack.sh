#!/usr/bin/env bash
# F5 local "go live" stack: Postgres 16 + Redis, the contract's seeded mock world
# (`pnpm db:seed:mock-world`), the backend's fake GitHub (dev sign-in as the mock user) and the real API.
#
#   frontend/scripts/live-stack.sh                      # foreground; Ctrl-C stops what it started
#   VITE_API_MODE=live pnpm --filter @ahal/web dev      # then sign in at http://localhost:5173
#   pnpm --filter @ahal/web e2e:live                    # or the live Playwright suite (reseeds first)
#
# Database:
#   - Docker up: infra/docker-compose.yml's Postgres/Redis, i.e. your normal dev database
#     (ahal@5432), which is reseeded with the mock world.
#   - Docker down (Linux only): a throwaway cluster from local binaries on :54329 and Redis on :63799;
#     as root, initdb runs as `postgres` in ~postgres/ahal-live.
# Writes frontend/e2e/live/.stack.env (DATABASE_URL) so e2e:live can reseed; removed on exit.
# Dev only: never point it at real data.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STACK_FILE="$ROOT/frontend/e2e/live/.stack.env"
OWN_LIVE_DIR=""
if [[ -z "${AHAL_LIVE_DIR:-}" ]]; then OWN_LIVE_DIR=1; fi
LIVE_DIR="${AHAL_LIVE_DIR:-$(mktemp -d -t ahal-live-XXXXXX)}"
PG_PORT="${AHAL_LIVE_PG_PORT:-54329}"
REDIS_PORT="${AHAL_LIVE_REDIS_PORT:-63799}"
API_PORT="${API_PORT:-4000}"
GH_PORT="${FAKE_GITHUB_PORT:-4010}"
WEB_ORIGIN="${WEB_ORIGIN:-http://localhost:5173}"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"

GROUPS_STARTED=() # process-group ids of the children this script started
STOP_PG=()
cleanup() {
  for pgid in ${GROUPS_STARTED[@]+"${GROUPS_STARTED[@]}"}; do kill -- "-$pgid" 2>/dev/null || true; done
  if ((${#STOP_PG[@]})); then "${STOP_PG[@]}" >/dev/null 2>&1 || true; fi
  rm -f "$STACK_FILE"
  if [[ -n "$OWN_LIVE_DIR" ]]; then rm -rf "$LIVE_DIR"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

log() { printf '[live-stack] %s\n' "$*"; }
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
# Starts a command in its own process group (so cleanup stops its whole tree) and records the group.
start() { # log file, command...
  local out="$1"
  shift
  setsid "$@" >"$out" 2>&1 &
  LAST_PID=$!
  GROUPS_STARTED+=("$LAST_PID")
}

for p in "$API_PORT" "$GH_PORT"; do
  if port_busy "$p"; then
    log "port $p is already in use: stop that process first"
    exit 1
  fi
done

mkdir -p "$LIVE_DIR"
if docker info >/dev/null 2>&1; then
  log "Docker is up: infra/docker-compose.yml (your dev database ahal@5432 is reseeded)"
  docker compose -f "$ROOT/infra/docker-compose.yml" up -d --wait postgres redis
  DATABASE_URL="postgres://ahal:ahal@localhost:5432/ahal"
  REDIS_URL="redis://localhost:6379"
else
  log "Docker is down: local Postgres :$PG_PORT and Redis :$REDIS_PORT"
  for p in "$PG_PORT" "$REDIS_PORT"; do
    if port_busy "$p"; then
      log "port $p is already in use: set AHAL_LIVE_PG_PORT / AHAL_LIVE_REDIS_PORT"
      exit 1
    fi
  done
  as_pg=()
  PG_DIR="${AHAL_LIVE_PG_DIR:-$LIVE_DIR/pg}"
  if [[ "$(id -u)" == "0" ]]; then
    # initdb refuses root: run Postgres as `postgres`, in a folder of its own that it can reach.
    as_pg=(runuser -u postgres --)
    PG_DIR="${AHAL_LIVE_PG_DIR:-$(getent passwd postgres | cut -d: -f6)/ahal-live}"
    mkdir -p "$PG_DIR" && chown postgres "$PG_DIR" && chmod 700 "$PG_DIR"
  fi
  if [[ ! -f "$PG_DIR/data/PG_VERSION" ]]; then
    ${as_pg[@]+"${as_pg[@]}"} "$PG_BIN/initdb" -D "$PG_DIR/data" -U ahal --auth=trust >/dev/null
  fi
  ${as_pg[@]+"${as_pg[@]}"} "$PG_BIN/pg_ctl" -D "$PG_DIR/data" -l "$PG_DIR/pg.log" -o "-p $PG_PORT -k $PG_DIR" -w start >/dev/null
  STOP_PG=(${as_pg[@]+"${as_pg[@]}"} "$PG_BIN/pg_ctl" -D "$PG_DIR/data" -m fast stop)
  "$PG_BIN/psql" -h localhost -p "$PG_PORT" -U ahal -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='ahal'" | grep -q 1 ||
    "$PG_BIN/createdb" -h localhost -p "$PG_PORT" -U ahal ahal
  start "$LIVE_DIR/redis.log" redis-server --port "$REDIS_PORT" --save '' --appendonly no --dir "$LIVE_DIR"
  DATABASE_URL="postgres://ahal@localhost:$PG_PORT/ahal"
  REDIS_URL="redis://localhost:$REDIS_PORT"
fi

export NODE_ENV=development LOG_LEVEL="${LOG_LEVEL:-warn}" DATABASE_URL REDIS_URL API_PORT WEB_ORIGIN
SESSION_SECRET="${SESSION_SECRET:-$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')}"
export SESSION_SECRET
export GITHUB_WEBHOOK_SECRET="${GITHUB_WEBHOOK_SECRET:-dev-webhook-secret}"
export GITHUB_CLIENT_ID=dev-client GITHUB_CLIENT_SECRET=dev-secret
export GITHUB_OAUTH_URL="http://localhost:$GH_PORT" GITHUB_API_URL="http://localhost:$GH_PORT"
export FAKE_GITHUB_PORT="$GH_PORT" API_ORIGIN="http://localhost:$API_PORT"

cd "$ROOT"
log "seeding the mock world"
pnpm --silent db:seed:mock-world

log "fake GitHub on :$GH_PORT"
start "$LIVE_DIR/fake-github.log" pnpm --silent --filter @ahal/api dev:fake-github

log "API on :$API_PORT (WEB_ORIGIN $WEB_ORIGIN)"
# The preload only changes anything where IPv6 is missing (the API listens on '::').
start "$LIVE_DIR/api.log" bash -c "cd backend/apps/api && exec pnpm exec tsx --conditions=@ahal/source \
  --import '$ROOT/frontend/scripts/ipv4-listen.mjs' src/server.ts"
API_PID=$LAST_PID

for _ in $(seq 1 120); do
  if ! kill -0 "$API_PID" 2>/dev/null; then
    log "the API exited; see $LIVE_DIR/api.log"
    tail -20 "$LIVE_DIR/api.log"
    exit 1
  fi
  if curl -fsS "http://localhost:$API_PORT/healthz" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsS "http://localhost:$API_PORT/healthz" >/dev/null || {
  log "the API did not come up; see $LIVE_DIR/api.log"
  exit 1
}

printf 'DATABASE_URL=%s\n' "$DATABASE_URL" >"$STACK_FILE"
log "ready: API http://localhost:$API_PORT, logs in $LIVE_DIR (Ctrl-C to stop)"
if [[ -n "${AHAL_LIVE_READY_FILE:-}" ]]; then echo ok >"$AHAL_LIVE_READY_FILE"; fi
wait
