#!/usr/bin/env bash
# API-contract §10 walkthrough against the local stack (compose + seeded mock world + fake GitHub + pnpm dev).
# Usage: walkthrough.sh <scratch dir>  (writes the cookie jar there; prints the evidence to stdout)
set -u
ROOT=$(git rev-parse --show-toplevel); A=http://localhost:4000/api/v1; J=$1/jar; rm -f "$J"
H=$(mktemp); B=$(mktemp)
# req LABEL METHOD URL [curl args...]: prints status, selected headers, body excerpt
req() {
  local label=$1 method=$2 url=$3; shift 3
  local code; code=$(curl -s -X "$method" -D "$H" -o "$B" -w '%{http_code}' -c "$J" -b "$J" "$@" "$url")
  local hdr; hdr=$(grep -iE '^(content-type|etag|cache-control|location|ratelimit-limit|x-request-id):' "$H" | tr -d '\r' | sed 's/^/    /')
  printf '### %s\n%s %s → %s\n%s\n    body: %s\n\n' "$label" "$method" "${url#http://localhost:4000}" "$code" "$hdr" "$(head -c 260 "$B" | tr '\n' ' ')"
  LAST=$code
}
hdr() { grep -i "^$1:" "$H" | head -1 | cut -d' ' -f2- | tr -d '\r'; }
body() { cat "$B"; }

echo "## System"
req "S02 healthz" GET http://localhost:4000/healthz
req "S03 readyz" GET http://localhost:4000/readyz
echo "## Signed out"
req "E04 signed out → 401 problem+json with requestId" GET "$A/me"
echo "## Sign-in (real OAuth code against the fake GitHub)"
LOC=$(curl -s -o /dev/null -w '%{redirect_url}' -c "$J" -b "$J" "$A/auth/github/login?returnTo=/repos")
CB=$(curl -s -o /dev/null -w '%{redirect_url}' "$LOC")
req "E02 callback" GET "$CB"
req "E04 me" GET "$A/me"; CSRF=$(body | jq -r .csrfToken)
echo "## Read path"
req "E05 repos" GET "$A/repos"; REPO=$(body | jq -r '[.data[]|select(.fullName|endswith("storefront"))][0].id')
req "E06 repo" GET "$A/repos/$REPO"
req "E07 overview 30d" GET "$A/repos/$REPO/overview?window=30d"
req "E08 prs" GET "$A/repos/$REPO/prs"; PR=$(body | jq -r '.data[0].number')
req "E09 pr" GET "$A/repos/$REPO/prs/$PR"; PRED=$(body | jq -r '.predictions[0].predictionId')
req "E10 prediction" GET "$A/predictions/$PRED"; ETAG=$(hdr etag); ITEM=$(body | jq -r '.items[0].id')
req "E10 again with If-None-Match → 304" GET "$A/predictions/$PRED" -H "If-None-Match: $ETAG"
req "E11 graph depth=2 source=STATIC" GET "$A/predictions/$PRED/graph?depth=2&source=STATIC"
echo "    nodes=$(body | jq '.nodes|length') edges=$(body | jq '.edges|length') totalNodes=$(body | jq .totalNodes) maxDepth=$(body | jq '[.nodes[].depth]|max') sources=$(body | jq -c '[.nodes[]|select(.isChanged|not)|.source]|unique')"; echo
req "E14 accuracy" GET "$A/repos/$REPO/accuracy"
req "E15 settings" GET "$A/repos/$REPO/settings"; SETAG=$(hdr etag)
echo "## Dismissals"
req "E12 without CSRF → 403" POST "$A/predictions/$PRED/items/$ITEM/dismissals" -H 'content-type: application/json' -d '{"reason":"test_only"}'
req "E12 dismiss" POST "$A/predictions/$PRED/items/$ITEM/dismissals" -H "x-csrf-token: $CSRF" -H 'content-type: application/json' -d '{"reason":"test_only"}'; DIS=$(body | jq -r .id)
req "E12 again → 409 conflict with existingDismissalId" POST "$A/predictions/$PRED/items/$ITEM/dismissals" -H "x-csrf-token: $CSRF" -H 'content-type: application/json' -d '{"reason":"test_only"}'
req "E13 undo → 204" DELETE "$A/dismissals/$DIS" -H "x-csrf-token: $CSRF"
req "E13 again → 404" DELETE "$A/dismissals/$DIS" -H "x-csrf-token: $CSRF"
echo "## Settings"
req "E16 with If-Match → 200" PATCH "$A/repos/$REPO/settings" -H "x-csrf-token: $CSRF" -H "If-Match: $SETAG" -H 'content-type: application/json' -d '{"commentThreshold":35}'
req "E16 with the stale If-Match → 412" PATCH "$A/repos/$REPO/settings" -H "x-csrf-token: $CSRF" -H "If-Match: $SETAG" -H 'content-type: application/json' -d '{"commentThreshold":40}'
req "E16 llmSummary without tokens → 422" PATCH "$A/repos/$REPO/settings" -H "x-csrf-token: $CSRF" -H 'content-type: application/json' -d '{"llmSummary":true,"budget":{"llmTokensPerMonth":0}}'
for R in $(curl -s -b "$J" "$A/repos" | jq -r '.data[].id'); do
  E=$(curl -s -b "$J" "$A/repos/$R/settings" | jq -r .enforceTestSelectionEligible)
  ADMIN=$(curl -s -b "$J" "$A/repos/$R" | jq -r .permissions.canAdmin)
  [ "$E" = false ] && req "E16 enforceTestSelection on not-eligible $R (admin: $ADMIN) → 409, or 403 if not admin" PATCH "$A/repos/$R/settings" -H "x-csrf-token: $CSRF" -H 'content-type: application/json' -d '{"enforceTestSelection":true}'
done
echo "## Not visible → 404"
req "E06 unknown repo" GET "$A/repos/repo_01ZZZZZZZZ"
echo "## Webhooks"
SECRET=$(grep '^GITHUB_WEBHOOK_SECRET=' "$ROOT/.env" | cut -d= -f2-)
P="$ROOT/backend/apps/api/test/fixtures/webhooks/pull_request.opened.json"
SIG=$(node -e 'const c=require("crypto"),f=require("fs");process.stdout.write("sha256="+c.createHmac("sha256",process.argv[1]).update(f.readFileSync(process.argv[2])).digest("hex"))' "$SECRET" "$P")
DID=walk-$(date +%s)
req "S01 bad signature → 401" POST http://localhost:4000/webhooks/github -H 'content-type: application/json' -H 'x-github-event: pull_request' -H "x-github-delivery: $DID-bad" -H 'x-hub-signature-256: sha256=00' --data-binary @"$P"
req "S01 good signature → 202" POST http://localhost:4000/webhooks/github -H 'content-type: application/json' -H 'x-github-event: pull_request' -H "x-github-delivery: $DID" -H "x-hub-signature-256: $SIG" --data-binary @"$P"
req "S01 same delivery again → 200 duplicate" POST http://localhost:4000/webhooks/github -H 'content-type: application/json' -H 'x-github-event: pull_request' -H "x-github-delivery: $DID" -H "x-hub-signature-256: $SIG" --data-binary @"$P"
echo "## Registry"
req "OpenAPI" GET "$A/openapi.json"
echo "    E paths: $(body | jq '[.paths|keys[]|select(startswith("/api/v1/") and (contains("openapi")|not))]|length') path keys; operations: $(body | jq '[.paths[]|keys[]]|length')"; echo
echo "## Logout"
req "E03 logout" POST "$A/auth/logout" -H "x-csrf-token: $CSRF"
req "E04 after logout → 401" GET "$A/me"
rm -f "$H" "$B"
