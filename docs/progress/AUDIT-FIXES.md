# Backend fixes from the frontend API audit

Branch `be/audit-fixes`, cut from `main` (af38cb2). The audit's findings A1, A7, A10, A12 and A13 had their cause in the
API or the contract. Contract 1.6.1 → 1.7.0.

| Finding | Before | Now |
| --- | --- | --- |
| A1 · High | E10 `commentUrl` was always null for real PRs | E10 links to the PR's comment. The link is read with the report, because the comment is posted after the immutable report is saved. A comment deleted on GitHub is forgotten at the next analysis |
| A7 · Medium | 503 without `Retry-After` on the dashboard endpoints | Every 503 has it: 5 s, or the time until GitHub's rate limit resets |
| A10 · Medium | A failed sign-in showed raw JSON on the API's address | E01/E02 redirect to `/login?error=<code>`. Only our own code goes into the URL |
| A12 · Medium | PR history had no `calibrated` | E09 `predictions[].calibrated` |
| A13 · Low | A malformed ID gave an undocumented 422 | 404 `not_found`, like an unknown ID, on every dashboard endpoint with an ID in its path |

Found on the way: the "API 5xx rate" alert reads the response status, so a broken sign-in would have become invisible
behind the redirect. The request metric now records the failure's own status.

## Breaking-change check

`oasdiff` against `main` reports one error: the `Set-Cookie` header of E01's `302` became optional, because a failed
sign-in sets no cookie. A PR therefore needs the `breaking-contract` label. The web app needs no change for it: the login
page already shows "Sign-in failed. Try again." for any `error`.

`contracts.yml` now also runs when a label is added. Before, the label could not turn a failed check green without another
push.

## Left for a frontend session

- A1: replace the "No comment posted (low risk)" text (`ReportHeader.tsx`, `docs/frontend-spec.md`). Null means "no
  comment link".
- A7: wait for `Retry-After` on a 503 too, not only on a 429 (`lib/query.ts`). It can be up to an hour, so show the
  error instead of waiting silently.
- A1, second part: an open report keeps its first answer (`staleTime: Infinity` in `usePrediction.ts`), and the comment is
  posted just after the report is ready. Refetch while `commentUrl` is null.
- A12: show "uncalibrated" in the PR history.
- All other findings of the audit.

## Independent review

No must-fix. Four should-fix and the nits, all addressed:

- A PR number beyond Postgres' integer range is 404 now, not a database error.
- GitHub's secondary rate limits (`Retry-After` with quota left) are recognised, also on the OAuth call. No answer from
  GitHub at all counts as an outage (503), not as an internal error.
- When a deleted comment cannot be replaced (a locked conversation, for example), its ID is still forgotten.
- An over-long ID or a broken `%`-escape in the path is a 404 problem too, not Fastify's raw JSON.
- `Retry-After` is capped at one hour and never `NaN`.

## Known limit

While the server shuts down, Fastify itself answers new requests with a plain JSON 503, on sign-in too and without
`Retry-After`. This was so before.

## Verification

| Check | Result |
| --- | --- |
| `pnpm run ci` (includes the frontend's own tests, unchanged) | exit 0 |
| `pnpm test:int` | exit 0: db 50, API 64, worker 35, indexer 6, history 6, CLI 4 |
| API line coverage | 95.45 % (gate 85 %) |
| `pnpm contracts:build` | no diff |
| `oasdiff` v1.41.0 against `main` | 1 breaking change, see above |
| Real GitHub | not run |
