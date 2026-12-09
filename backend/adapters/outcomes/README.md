# @ahal/outcomes

The outcome tracker (B8, ADR 0018): links each prediction to what happened after it.

| Module | What it does |
| --- | --- |
| `ingest.ts` | `ingest-ci`: reads a completed GitHub Actions run (run, jobs of its attempt, report artifacts) and stores it when it is on the default branch or on a PR head AHAL analysed |
| `zip.ts`, `xml.ts`, `junit.ts` | In-memory, size-limited readers for artifact zips (stored / deflated entries) and JUnit XML (no DOCTYPE, no entities). Only file, suite, name, status and duration of each test case are kept |
| `link.ts` | Pure linking rules and the closing decision for one window |
| `track.ts` | `track-outcomes`: opens a merged PR's 14-day window, re-links it, closes it when due and history is complete |
| `export.ts` | `ahal outcomes export`: one JSON line per window, for calibration (B10) |
| `testing.ts` (`@ahal/outcomes/testing`) | `makeZip` for tests that serve artifact zips |

## Linking rules

- **`ci_fail` / `pr_head`:** runs on the predicted head (not default-branch runs) whose latest attempt concluded
  `failure` or `timed_out`. A re-run that passed replaces the failed attempt.
- **`ci_fail` / `post_merge`:** failed default-branch runs on the merge commit (position 0) or one of the next 10
  default-branch commits before `closes_at`, with the commit's `position`. Observed, not claimed caused.
- **`revert`, `hotfix`, `szz`:** B3 bug links whose inducing commit is the merge commit or a commit B3 attributed to
  the PR (`commits.pr_number`, or the SZZ PR cache), known in `[merged_at, closes_at)`. One outcome per method and
  fix commit.
- **Closing:** at or after `closes_at` + 6 h (`CI_SETTLE_MS`, for CI on the last commits), and only when the mined history has a commit at or after `closes_at` or its
  head is GitHub's current default-branch head. Otherwise the window stays open (`pendingReason`
  `history_missing` / `history_behind`) and the daily sweep reports it 72 hours after it was due. A closed window is
  final. PRs merged into another branch, or without a known merge commit, get no window.

## Export schema (v1)

`ahal outcomes export --out outcomes.jsonl [--installation inst_…] [--repo repo_…] [--closed-only]` writes one line
per outcome window, as canonical JSON (keys sorted), ordered by installation, repository, `mergedAt` and prediction
ID. `OutcomeExportLineSchema` in `src/export.ts` is the source of truth; every line is validated against it.

```ts
{
  v: 1,
  installationId: string,          // inst_…
  repoId: string,                  // repo_…
  repo: string,                    // owner/name
  prId: string,                    // pr_…
  prNumber: number,
  prediction: {
    id: string,                    // pred_…
    headSha: string,
    createdAt: string,             // ISO 8601
    score: number,                 // 0–100
    band: 'low' | 'medium' | 'high',
    calibrated: boolean,
    weightsVersion: string,
    terms: { name: string, rawValue: number, normalized: number, contribution: number }[],
    itemIds: string[],             // the report's shown items, in rank order
    estMinutesSaved: number | null,
  },
  window: {
    mergeSha: string,
    mergedAt: string,
    closesAt: string,              // mergedAt + 14 days
    closedAt: string | null,       // null: still open
    headMatches: boolean,          // the prediction was for the merged head
    pendingReason: string | null,  // history_missing | history_behind, while overdue
  },
  outcomes: {
    type: 'ci_fail' | 'revert' | 'hotfix' | 'szz' | 'error',
    phase: 'pr_head' | 'post_merge',
    ref: string,                   // workflow run ID (ci_fail) or fix commit SHA
    files: string[],               // files the bug link is about (empty for ci_fail)
    observedAt: string,            // run completion, or when the link became knowable
    detail: Record<string, unknown>,
    // ci_fail:              { workflow, attempt, conclusion, failedJobs: string[], sha, position? (post_merge) }
    // revert / hotfix / szz: { confidence: 'low' | 'medium' | 'high', inducing: string[] }
  }[],
  dismissals: {
    itemId: string,
    reason: string,
    userId: string,
    createdAt: string,
    undoneAt: string | null,
  }[],
}
```

Notes for calibration:

- Fit only on closed windows (`--closed-only`); an open window's outcomes can still grow.
- `post_merge` CI failures are correlation: weigh them by `position` or leave them out.
- A window belongs to the PR's final analysed head (`headMatches`); superseded predictions of the same PR have none.
