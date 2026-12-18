#!/bin/sh
# `pnpm security:images` (B9): builds the api and worker images, checks that the worker image has git, and scans
# both with trivy (pinned image). Fails on any HIGH or CRITICAL finding that has a fix; unfixed ones are listed in
# docs/security-review.md (F-13). Run from the repo root; needs Docker. Extra `docker build` flags go in
# IMAGES_BUILD_FLAGS (e.g. "--network host"); the trivy cache is TRIVY_CACHE (default ~/.cache/trivy).
set -eu
TRIVY="aquasec/trivy:0.58.2"
CACHE="${TRIVY_CACHE:-$HOME/.cache/trivy}"
mkdir -p "$CACHE"
for app in api worker; do
  # shellcheck disable=SC2086 # IMAGES_BUILD_FLAGS is a list of flags
  docker build ${IMAGES_BUILD_FLAGS:-} -f "infra/docker/Dockerfile.$app" -t "ahal-$app:scan" .
done
docker run --rm --entrypoint git ahal-worker:scan --version
for app in api worker; do
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$CACHE:/root/.cache/trivy" "$TRIVY" \
    image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 "ahal-$app:scan"
done
