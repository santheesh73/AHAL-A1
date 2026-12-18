# Reprocess a PR

## First choice: GitHub's "Re-run"

On the PR's *Checks* tab, **Re-run** the AHAL check. GitHub sends `check_run.rerequested` and AHAL analyses the head
again under a fresh job ID (a head that is no longer the PR's latest is skipped).

## When the check never appeared (no check run to re-run)

```bash
git ls-remote https://github.com/<owner>/<repo>.git refs/heads/<base branch>   # the base branch's current tip
ahal reprocess --installation <inst_… | GitHub installation id> --repo <owner/repo> --pr <n> --base <sha>
```

- The head defaults to the stored head of the PR (`--head <sha>` to choose another); the PR must be open and the
  repository enabled.
- It enqueues `analyze-pr` with a fresh job ID (`….reprocess<time>`); the check appears within the usual latency.
- Needs `DATABASE_URL` and `REDIS_URL`.

If the job fails again it lands in the dead-letter queue: see [dead-letters.md](dead-letters.md). A failed analysis
always completes its check `neutral` with a note, so the customer's build is never blocked.
