# Frontend: fix the API audit findings

> For one **Claude Code frontend session**. Start it with:
> **"Read docs/agents/prompts/FRONTEND-AUDIT-FIXES.md and follow it. Start in plan mode."**
> Built against `main` at `d1c8326`, contract **1.7.0**.

## 1. Goal

You are the frontend engineer of AHAL AI. An audit on 2026-12-22 compared `frontend/` with the API contract. The backend
half of its findings is merged (`docs/progress/AUDIT-FIXES.md`). Fix the frontend half: every item in sections 4 to 6.

This prompt holds all you need from the audit report. The report itself is not in the repository.

Out of scope: new screens, redesigns, new API endpoints, and refactoring that no finding needs.

## 2. Read first

1. `CLAUDE.md` and `frontend/CLAUDE.md`
2. `docs/agents/prompts/FRONTEND-KICKOFF-CC.md`, sections 3 and 4 (hard rules and routine)
3. `shared/contracts/Contract.md`: §1, §3, §6, the endpoints E03, E04, E09, E10, E12, E13, E15 and E16, and the 1.7.0
   changelog entry
4. `docs/frontend-spec.md` §5, §8, §10 and §11
5. `docs/progress/AUDIT-FIXES.md`

**Which one wins:** `Contract.md`, then this prompt, then `docs/frontend-spec.md`. This prompt knowingly differs from the
spec in five places, listed in section 7. You cannot edit the spec, so report those.

## 3. Rules

- Change only `frontend/`, plus `pnpm-lock.yaml` and `docs/agents/api-requests.md` if needed. CI enforces this on `fe/*`
  branches. Never edit `shared/`, `backend/`, `.github/` or `docs/frontend-spec.md`.
- API types come from `@ahal/contracts`. No `fetch()` outside `src/lib/api.ts`. No new dependency without asking.
- Never generate text about the analysis, hide an UNRESOLVED count, or drop "uncalibrated".
- Never skip, delete or weaken a test to get green. Change a test only when this prompt changes the behaviour it checks,
  and say so in the commit message.
- Branch `fe/audit-fixes` from an up-to-date `main`, unless your session was given a branch.
- **Do not push, open a PR or merge until I ask.**

Line numbers below are from `d1c8326`. Check each finding against the code first. If one no longer applies, say so and
skip it.

## 4. Do these first

**CI · The first test of a route file times out by chance**
- Seen so far, always as a 3000 ms `findBy…` timeout: `src/routes/graph.test.tsx:62` (on `main`, on PR 5 and in a local run)
  and the first test in `src/routes/settings.test.tsx` (on PR 5). Any route test file can be next.
- Cause: routes are split into chunks (`autoCodeSplitting`), so the first test in each file also waits while Vitest loads and
  transforms the page's code. Measured locally with that code loaded in `beforeAll`: settings 1141 → 333 ms, graph
  1574 → 548 ms. Cytoscape is not the cause, because `graph.test.tsx` mocks it.
- Fix it once for all route tests, in `src/test/`: load the route's chunk and its parents' chunks before the tests
  (`router.loadRouteChunk` works), with its own longer time limit. The 3000 ms waits then cover only rendering. No retries,
  no skip, and no longer waits in the tests.

**A2 · High · A failed logout looks like a logout**
- `src/features/auth/hooks/useLogout.ts` clears the cache and goes to `/login` in `onSettled`, whatever happened. After a
  network error, 429 or 5xx the user is still signed in and is not told.
- Clear the cache and go to `/login` only on 204 or 401. Otherwise stay on the page, keep the cache and show "Could not sign
  you out. Try again."

**A3 · High · One user's data stays visible to the next user**
- `refreshSession` in `src/lib/api.ts` fetches a new `/me` after `csrf_failed` and repeats the write, without checking that
  it is still the same user. If user B signed in from another tab, user A's tab repeats A's write **as B**, and A's report
  stays on screen.
- When `/me` returns a different user ID than the cached one, do not repeat the write. Clear the whole cache and reload the
  page.
- This must hold for every `/me` fetch, including the normal background refetch, not only the CSRF path.

**A1 · High · Reports claim "No comment posted (low risk)"**
- `src/features/predictions/components/ReportHeader.tsx:43`: the text is wrong. `commentUrl: null` says nothing about the
  risk. Show "No PR comment".
- The API posts the comment just after the report is ready, so an open report must pick up the link. Today
  `STALE.prediction` is `Infinity` and E10 is never fetched again.
  - Use a finite `staleTime` for E10 (60 s). Refetches are cheap: the API answers 304 while nothing changed.
  - While `commentUrl` is null and the report is less than 5 minutes old, refetch every 15 s. Then stop: many reports never
    get a comment. Do not poll in a hidden tab.
  - A refetch must not overwrite an optimistic dismissal or undo that is still in flight.
  - E11 (graph) stays `Infinity`.
- Update the comment in `usePrediction.ts`, which says that a report never changes.

## 5. Medium

**A5 · E16 · Reload after a 412 discards the user's edits**
- `SettingsForm.tsx:228-236`. After Reload, load the new values and ETag, then put back the fields this user had changed. The
  form stays dirty and nothing is saved until the user clicks Save.
- If the other person changed the same field, keep the user's value and say so at that field, with the new saved value.
  Otherwise the next save would silently overwrite it.
- Dialog text: "Someone else changed these settings. Reload to see their changes. Your edits are kept."
- Two tests check the old behaviour: `settings.test.tsx:129` and `e2e/live.spec.ts:77`.

**A6 · E13 · Double-clicking Undo sends two DELETEs**
- The second `onMutate` in `useUndoDismissal.ts` saves the state the first click already changed. If both fail, the item
  looks restored although it is still dismissed.
- `undo.isPending` is not enough: it changes only on the next render, and the Undo in the toast is a separate hook
  instance (`useDismissItem.ts`). Allow one undo per dismissal ID across all instances.

**A7 · Every query · `Retry-After` on a 503 is ignored**
- `queryRetryDelay` in `src/lib/query.ts` uses it only for `rate_limited`. Every `503 unavailable` has it now: usually 5 s,
  but up to 3600 s while GitHub limits AHAL.
- Up to 30 s: wait that long, then retry. Longer: do not retry. Show the error state with "Try again in about N minutes".
- Keep the behaviour for 429.

**A8 · E08, E09 · An unknown enum value crashes the page**
- `AnalysisStatusChip.tsx:27` destructures `undefined`. New enum values are not a breaking change (`Contract.md` §1).
- Give every label or style map keyed by an API enum a fallback: a neutral style and the raw value as text. That covers
  `src/lib/labels.ts` and the component maps, not only the status chip.

**A9 · E15, E16 · One new response field blocks every save**
- `SettingsForm.tsx:109` validates the whole response with the strict `RepoSettingsSchema`.
- Validate only the writable fields, with rules taken from the contract's schemas. Do not copy the limits.

**A11 · Losing access is not shown while data is cached**
- `QueryView.tsx:30` returns the cached data before it looks at the error.
- If a refetch returns 403 or 404, show the Forbidden or Not-found page instead of the data. Sections with
  `pageErrors={false}` show their error state. For any other error keep the data and add a small notice with Retry.

**A12 · E09 · The PR history hides "uncalibrated"**
- Entries have `calibrated: boolean` since 1.7.0. Pass it to `RiskBadge` in `PredictionHistory.tsx:27` and remove the
  outdated comment above the component.

## 6. Low

| ID | Where | Fix |
| --- | --- | --- |
| A14 | `src/lib/api.ts` | No request has a timeout. Add one of 30 s, combined with the caller's `signal`. It must end as `network_error` with Retry, not be swallowed like a cancelled request. Do not retry a timed-out query automatically: three tries would mean 90 s of loading. After a timed-out **write** the result is unknown, so refetch the affected data instead of assuming that it failed |
| A15 | `FileLink.tsx`, `ReportHeader.tsx`, `AccuracyPanels.tsx` | Render an API URL as a link only if it starts with `https:`, otherwise as plain text. Use one helper, and check for other places that put an API URL in `href` |
| A16 | `components/ui/textarea.tsx`, `DismissDialog` | A long string without spaces stretches the dialog and pushes Submit off screen. Limit the width and wrap long words. Test with 500 unbroken characters at 375 px and 1280 px |
| A17 | `useDismissItem.ts` (the `conflict` branch) | After a 409 the item shows the reason just chosen, not the stored one. Refetch the report |
| A18 | `useDismissItem.ts`, `useUndoDismissal.ts`, `useSaveSettings.ts` | After a successful write, invalidate the repository's overview and accuracy queries |
| A19 | Vite config, `src/main.tsx`, `AppProviders.tsx` | Live builds ship `mockServiceWorker.js` and about 450 KB of mock chunks. Leave them out. Mock-mode builds must keep them: the performance tests run on one (`playwright.perf.config.ts`) |
| A20 | Search fields of the repo list and PR list, `src/routes/-search.ts` | A search over 200 characters is dropped silently. Limit the inputs to 200 and cut a longer value from the URL to 200 |
| A21 | `NodeDetails.tsx:35` | `node.id.startsWith('item_')` parses an ID. Look the node up in `report.items` for its evidence. For the "not among them" note use `!node.isChanged`, after checking in `Contract.md` (E11) that every unchanged node is an affected item |
| A23 | Route loaders and page hooks | A failed first load is requested again about 0.1 s later, when the page mounts. After a 4xx, do not refetch on mount. Opening the page again later must still refetch |

**Only verify, no change expected:**
- **A10:** a failed sign-in now redirects to `/login?error=<code>`. Check `invalid_oauth_state`, `rate_limited` and
  `unavailable`: "Sign-in failed. Try again." Live: open `/api/v1/auth/github/callback?state=bad&code=x`.
- **A13:** a malformed ID now gives 404. `/repos/abc` must show the Not-found page.
- **A4:** `pnpm install --frozen-lockfile` already works on `main`.

**Not for this session:** A22, which is about documents outside `frontend/`.

## 7. Where this differs from the spec

List these in your report, each with the exact new wording, so that the spec can be updated on another branch:

1. §8, S6 header: "No comment posted (low risk)" becomes "No PR comment" (A1)
2. §5.3: E10 is no longer cached forever (A1)
3. §8, S9, the 412 row: edits are kept (A5)
4. §10: `unavailable` waits for `Retry-After` up to 30 s (A7)
5. §10: a background refetch that returns 403 or 404 replaces the content (A11)

If you need an API change, add a row to `docs/agents/api-requests.md` and carry on with the rest.

## 8. How to work

1. **Plan** in plan mode: your approach for each finding, the tests, and anything you disagree with. Wait for my approval.
2. **Build:** one commit per finding (`fix(web): …`); the Low ones may be grouped. For each behaviour change, write a test
   that fails without the fix, and see it fail.
3. **Test these cases in particular:**
   - A2: 204, 401, 429, 500 and a network error
   - A3: a different user on the CSRF path and on a background refetch. The write is sent once
   - A1: the link appears without a reload, polling stops, and a dismissal in flight survives a refetch
   - A5: both people changed the same field, and different fields
   - A6: a double click, and the toast's Undo together with the row's Undo, with E13 failing
   - A7: 503 with 5 s, with 3600 s and without the header
4. **Check.** All of these must pass:
   - `pnpm --filter @ahal/web lint`, `typecheck`, `test` and `build`
   - `pnpm --filter @ahal/web e2e`. In a container with Chromium installed, set `PLAYWRIGHT_CHROMIUM_PATH` (in Claude Code
     cloud sessions: `/opt/pw-browsers/chromium`) for this and the next two
   - `frontend/scripts/live-stack.sh`, then `pnpm --filter @ahal/web e2e:live`
   - `pnpm --filter @ahal/web e2e:perf`, because A19 changes the build
   - The whole `test` suite 5 times in a row, for the CI fix. Compare the first test of each route file before and after
   - A live-mode production build contains no `mockServiceWorker.js` and no mock chunk
5. **Look** at the changed screens in light and dark, at 375 px and 1280 px. axe must report no violations.
6. **Review:** give an independent review subagent the diff and this prompt. Fix what it finds.
7. **Report** in `frontend/PROGRESS.md`: a table with each finding, what changed and which test proves it; the section 7
   wording; what you did not verify. Leave clean local commits, then ask me whether to push.

If the session stops, continue from the git log and `frontend/PROGRESS.md`.
