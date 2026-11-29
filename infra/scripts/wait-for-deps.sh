#!/usr/bin/env bash
# Waits until Postgres and Redis accept TCP connections. Reads DATABASE_URL / REDIS_URL (defaults match
# infra/docker-compose.yml). Usage: infra/scripts/wait-for-deps.sh [timeout-seconds]
set -euo pipefail

TIMEOUT="${1:-60}"
DATABASE_URL="${DATABASE_URL:-postgres://ahal:ahal@localhost:5432/ahal}"
REDIS_URL="${REDIS_URL:-redis://localhost:6379}"

host_port() { # url default-port → "host port"
  local rest="${1#*://}"
  rest="${rest#*@}"
  rest="${rest%%/*}"
  local host="${rest%%:*}" port="${rest##*:}"
  [[ "$port" == "$host" ]] && port="$2"
  echo "$host $port"
}

wait_for() { # name host port
  local deadline=$((SECONDS + TIMEOUT))
  until (exec 3<>"/dev/tcp/$2/$3") 2>/dev/null; do
    if ((SECONDS >= deadline)); then
      echo "✖ $1 at $2:$3 not reachable after ${TIMEOUT}s" >&2
      exit 1
    fi
    sleep 1
  done
  echo "✔ $1 at $2:$3"
}

read -r pg_host pg_port < <(host_port "$DATABASE_URL" 5432)
read -r redis_host redis_port < <(host_port "$REDIS_URL" 6379)
wait_for postgres "$pg_host" "$pg_port"
wait_for redis "$redis_host" "$redis_port"
