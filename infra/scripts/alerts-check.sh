#!/bin/sh
# `pnpm alerts:check` (B9): validates infra/alerts/ahal.rules.yml and runs its promtool unit tests in the pinned
# Prometheus image. Needs Docker; no network access beyond pulling the image.
set -eu
IMAGE="prom/prometheus:v3.5.0"
DIR="$(cd "$(dirname "$0")/../alerts" && pwd)"
run() { docker run --rm -v "$DIR:/rules:ro" -w /rules --entrypoint promtool "$IMAGE" "$@"; }
run check rules ahal.rules.yml
run test rules ahal.rules.test.yml
