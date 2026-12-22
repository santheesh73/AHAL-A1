#!/bin/sh
# `pnpm security:secrets` (ADR 0022): scans the whole git history for credentials with gitleaks (release binary, pinned
# by version and SHA-256). Known false positives are listed by fingerprint in .gitleaksignore. Linux x64 only; set
# GITLEAKS to use an installed binary elsewhere. A real finding: revoke the key first (docs/runbooks/rotate-secrets.md).
set -eu
VERSION="8.30.1"
SHA256="551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"
if [ -z "${GITLEAKS:-}" ]; then
  DIR="$(mktemp -d)"
  trap 'rm -rf "$DIR"' EXIT
  curl -sSfL -o "$DIR/gitleaks.tar.gz" \
    "https://github.com/gitleaks/gitleaks/releases/download/v$VERSION/gitleaks_${VERSION}_linux_x64.tar.gz"
  echo "$SHA256  $DIR/gitleaks.tar.gz" | sha256sum -c - >/dev/null
  tar -xzf "$DIR/gitleaks.tar.gz" -C "$DIR" gitleaks
  GITLEAKS="$DIR/gitleaks"
fi
"$GITLEAKS" git --redact --no-banner --verbose .
