// ingest-ci (B8, ADR 0018): stores a completed GitHub Actions workflow run — its jobs and its JUnit test cases — when
// it matters to AHAL: the run is on the default branch (post-merge CI, test durations) or on the head of a PR AHAL
// knows. Every other run is acknowledged and dropped. Reports are read in memory under limits; nothing is written
// to disk, and no output, message or log text is kept.
import {
  ciRepo,
  isPrHeadRun,
  saveCiRun,
  storedRunAttempt,
  withTenant,
  type CiTestRecord,
  type DbClient,
  type TestsStatus,
} from '@ahal/db';
import type { ActionsSource, ArtifactFacts, WorkflowRunFacts } from '@ahal/github';

import { JunitError, looksLikeJunit, parseJunit } from './junit.js';
import { readZip, ZipError } from './zip.js';

export interface ArtifactLimits {
  /** Bytes downloaded per run, over all its report artifacts. */
  maxDownloadBytes: number;
  /** Bytes unzipped per run. */
  maxUnzippedBytes: number;
  /** XML files read per run. */
  maxXmlFiles: number;
  /** Time for all of a run's downloads. */
  timeoutMs: number;
  /** Test cases kept per run. */
  maxCases: number;
}

export const DEFAULT_ARTIFACT_LIMITS: ArtifactLimits = {
  maxDownloadBytes: 25 * 1024 * 1024,
  maxUnzippedBytes: 100 * 1024 * 1024,
  maxXmlFiles: 50,
  timeoutMs: 60_000,
  maxCases: 100_000,
};

/** Artifact names that may hold test reports; other artifacts (builds, coverage HTML, …) are not downloaded. */
export const REPORT_ARTIFACT = /junit|xunit|test|report|result/i;
/** Report artifacts read first: the name says JUnit / xUnit. */
export const JUNIT_ARTIFACT = /junit|xunit/i;

export interface IngestDeps {
  db: DbClient;
  actions: ActionsSource;
  limits?: Partial<ArtifactLimits>;
  now?: () => number;
}

export interface IngestInput {
  /** The tenant (inst_…). */
  tenant: string;
  repoId: string;
  installationId: number;
  workflowRunId: number;
}

export type IngestResult =
  | {
      status: 'stored';
      onDefaultBranch: boolean;
      attempt: number;
      testsStatus: TestsStatus;
      tests: number;
    }
  | { status: 'stale' | 'irrelevant' | 'gone' | 'in_progress' | 'unknown_repo'; detail?: string };

/** A run is the default branch's when it ran for a commit on it: not a PR run from a branch of the same name. */
export const isDefaultBranchRun = (run: WorkflowRunFacts, defaultBranch: string): boolean =>
  run.headBranch === defaultBranch && !run.event.startsWith('pull_request');

const ms = (a: string | null, b: string | null) =>
  a && b ? Math.max(0, Date.parse(b) - Date.parse(a)) : null;

/** Reads a run's report artifacts (exported for tests). */
export async function readReports(
  deps: IngestDeps,
  ref: { installationId: number; owner: string; repo: string },
  artifacts: readonly ArtifactFacts[],
  limits: ArtifactLimits,
): Promise<{ status: TestsStatus; tests: CiTestRecord[] }> {
  // JUnit-named artifacts first, then by ID (deterministic).
  const candidates = artifacts
    .filter((a) => REPORT_ARTIFACT.test(a.name))
    .sort(
      (x, y) =>
        Number(JUNIT_ARTIFACT.test(y.name)) - Number(JUNIT_ARTIFACT.test(x.name)) || x.id - y.id,
    );
  if (!candidates.length) return { status: 'none', tests: [] };
  const now = deps.now ?? Date.now;
  const deadline = now() + limits.timeoutMs;
  let downloaded = 0;
  let unzipped = 0;
  let files = 0;
  let expired = false;
  let skipped = false;
  const tests: CiTestRecord[] = [];
  // An artifact too big for what is left of the budget is skipped on its own (a large HTML report must not hide a
  // small JUnit one). Any other limit or error marks the whole run: partial reads are never kept.
  for (const a of candidates) {
    if (a.expired) {
      expired = true;
      continue;
    }
    if (downloaded + a.sizeInBytes > limits.maxDownloadBytes) {
      skipped = true;
      continue;
    }
    const left = deadline - now();
    if (left <= 0) return { status: 'too_large', tests: [] };
    let got: Awaited<ReturnType<ActionsSource['downloadArtifact']>>;
    try {
      got = await deps.actions.downloadArtifact(ref, a.id, {
        maxBytes: limits.maxDownloadBytes - downloaded,
        timeoutMs: left,
      });
    } catch (e) {
      // The run's conclusion and jobs still count: a failed download costs only its test durations.
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      return { status: timedOut ? 'too_large' : 'error', tests: [] };
    }
    if (got.status === 'gone') {
      expired = true;
      continue;
    }
    if (got.status === 'too_large') return { status: 'too_large', tests: [] };
    downloaded += got.bytes.length;
    try {
      const entries = readZip(got.bytes, (n) => n.toLowerCase().endsWith('.xml'), {
        maxEntries: limits.maxXmlFiles - files,
        maxTotalBytes: limits.maxUnzippedBytes - unzipped,
      });
      for (const e of entries) {
        files++;
        unzipped += e.data.length;
        const xml = e.data.toString('utf8');
        if (!looksLikeJunit(xml)) continue;
        for (const c of parseJunit(xml, limits.maxCases - tests.length)) tests.push(c);
      }
    } catch (e) {
      if (e instanceof ZipError) return { status: e.tooLarge ? 'too_large' : 'error', tests: [] };
      if (e instanceof JunitError)
        return {
          status: /more than \d+ test cases/.test(e.message) ? 'too_large' : 'error',
          tests: [],
        };
      return { status: 'error', tests: [] };
    }
  }
  if (tests.length) return { status: 'parsed', tests };
  return { status: expired ? 'expired' : skipped ? 'too_large' : 'none', tests: [] };
}

export async function ingestWorkflowRun(
  deps: IngestDeps,
  input: IngestInput,
): Promise<IngestResult> {
  const limits = { ...DEFAULT_ARTIFACT_LIMITS, ...deps.limits };
  const repo = await withTenant(deps.db, input.tenant, (tx) => ciRepo(tx, input.repoId));
  if (!repo) return { status: 'unknown_repo' };
  const [owner = '', name = ''] = repo.fullName.split('/');
  const ref = { installationId: input.installationId, owner, repo: name };

  const run = await deps.actions.workflowRun(ref, input.workflowRunId);
  if (!run) return { status: 'gone', detail: 'run not found' };
  if (run.status !== 'completed') return { status: 'in_progress' };
  const onDefaultBranch = isDefaultBranchRun(run, repo.defaultBranch);
  const pre = await withTenant(deps.db, input.tenant, async (tx) => ({
    relevant: onDefaultBranch || (await isPrHeadRun(tx, input.repoId, run.headSha, run.prNumbers)),
    stored: await storedRunAttempt(tx, run.id),
  }));
  if (!pre.relevant) return { status: 'irrelevant' };
  if (pre.stored !== null && pre.stored > run.attempt) return { status: 'stale' };

  const jobs = await deps.actions.runJobs(ref, run.id, run.attempt);
  const reports = await readReports(
    deps,
    ref,
    await deps.actions.runArtifacts(ref, run.id),
    limits,
  );
  const saved = await withTenant(deps.db, input.tenant, (tx) =>
    saveCiRun(
      tx,
      {
        id: run.id,
        repoId: input.repoId,
        workflowName: run.name,
        headSha: run.headSha,
        headBranch: run.headBranch,
        event: run.event,
        attempt: run.attempt,
        conclusion: run.conclusion,
        onDefaultBranch,
        prNumbers: run.prNumbers,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        durationMs: ms(run.startedAt, run.completedAt),
        testsStatus: reports.status,
      },
      jobs.map((j) => ({
        id: j.id,
        name: j.name,
        conclusion: j.conclusion,
        startedAt: j.startedAt,
        completedAt: j.completedAt,
        durationMs: ms(j.startedAt, j.completedAt),
      })),
      reports.tests,
    ),
  );
  if (saved === 'stale') return { status: 'stale' };
  return {
    status: 'stored',
    onDefaultBranch,
    attempt: run.attempt,
    testsStatus: reports.status,
    tests: reports.tests.length,
  };
}
