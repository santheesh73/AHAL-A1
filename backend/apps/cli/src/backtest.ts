// `ahal backtest` (B5, ADR 0015): the I/O driver of the benchmark. It reads the pinned repository list, the
// preregistration and the mined history, samples PRs with `@ahal/bench`, replays each one through `analyzeRepo`
// with history read strictly before its base commit, and writes the report files. Everything that decides a number
// lives in `@ahal/bench` (pure); this file only moves data between the clone, the indexer and the files.
import type { Command } from 'commander';

import {
  assembleRun,
  assertOfficialAllowed,
  calibrationRow,
  DEFAULT_WINDOW,
  historyAtBase,
  historyInputOf,
  isCodeFile,
  jsonLine,
  labelsFor,
  preregistrationStatus,
  rankAll,
  renderCsv,
  renderMarkdown,
  sampleCalibrationPrs,
  samplePrs,
  splitSizes,
  splitWindows,
  stableJson,
  toBacktest,
  type BacktestRun,
  type CalibrationRow,
  type ChangedFile,
  type HistoryAtBase,
  type MinedData,
  type PrOutcome,
  type RunConfig,
  type RunMeta,
  type SampledPr,
  type T1Outcome,
} from '@ahal/bench';
import type { CochangePair } from '@ahal/history';
import type { AnalyzeRepoOptions, AnalyzeRepoResult } from '@ahal/indexer';

/** E11 node limit used for the `ahal` ranking (the report default; the ranking is cut at MAX_K anyway). */
export const BACKTEST_GRAPH_LIMIT = 500;

export interface BenchRepo {
  name: string;
  url: string;
  commit: string;
}

/**
 * The few fields `evaluation/repos.yaml` holds, read without a YAML library: `- name:` starts an entry, `url:` and
 * `commit:` fill it, comments and folded `reason` text are ignored.
 */
export function parseReposYaml(text: string): BenchRepo[] {
  const repos: Partial<BenchRepo>[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd();
    if (/^\s*#/.test(line)) continue;
    const m = /^\s*(-\s+)?(name|url|commit):\s*(\S+)\s*$/.exec(line);
    if (!m) continue;
    if (m[1]) repos.push({});
    const current = repos.at(-1);
    if (!current) continue;
    current[m[2] as keyof BenchRepo] = m[3]!;
  }
  return repos.map((r, i) => {
    if (!r.name || !r.url || !r.commit || !/^[0-9a-f]{40}$/.test(r.commit))
      throw new Error(`repos.yaml entry ${i + 1} needs name, url and a 40-character commit`);
    return r as BenchRepo;
  });
}

/** `owner/name` from a GitHub URL (for blob links in the report). */
export const fullNameOf = (url: string): string => {
  const m = /github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return m ? m[1]! : 'local/repo';
};

/** Changed code files of a diff with their changed line counts (old path for a deletion). */
export function changedCodeFiles(diff: AnalyzeRepoResult['diff']): ChangedFile[] {
  const size = (ranges: readonly (readonly [number, number])[]) =>
    ranges.reduce((n, [a, b]) => n + (b - a + 1), 0);
  const out = new Map<string, number>();
  for (const f of diff) {
    const path = f.status === 'deleted' ? f.oldPath : f.path;
    if (f.binary || !isCodeFile(path)) continue;
    out.set(path, (out.get(path) ?? 0) + size(f.added) + size(f.removed));
  }
  return [...out].map(([path, lines]) => ({ path, lines }));
}

export interface ReplayOptions {
  clone: string;
  repoFullName: string;
  scip: boolean;
  install: boolean;
}

/** One replayed prediction: what the methods ranked, before any label is looked at. */
export interface Replay {
  changed: ChangedFile[];
  rankings: ReturnType<typeof rankAll>;
  inputHash: string;
  selectedTests: string[];
  result: AnalyzeRepoResult;
}

/**
 * Replays PR `pr` (base = the commit before it on the line): runs the full B2–B4 prediction with history as of the
 * base and derives every method's ranking from it. Reads nothing after the base (the leakage test checks this).
 */
export async function replayPr(
  analyzeRepo: (o: AnalyzeRepoOptions) => Promise<AnalyzeRepoResult>,
  mined: MinedData,
  pr: Pick<SampledPr, 'sha' | 'seq' | 'baseSha' | 'baseCommittedAt' | 'prNumber'>,
  options: ReplayOptions,
): Promise<Replay> {
  let hist: HistoryAtBase | null = null;
  const result = await analyzeRepo({
    repo: options.clone,
    base: pr.baseSha,
    head: pr.sha,
    ...(options.scip ? {} : { scip: false }),
    ...(options.install ? { install: true } : {}),
    report: {
      repoFullName: options.repoFullName,
      prNumber: pr.prNumber ?? 1,
      graphLimit: BACKTEST_GRAPH_LIMIT,
      history: ({ changedFiles }) => {
        hist = historyAtBase(mined, pr, changedFiles);
        return Promise.resolve({
          history: historyInputOf(hist, changedFiles),
          commitCount: hist.view.commitCount,
        });
      },
    },
  });
  if (!result.report) throw new Error('analyzeRepo returned no report');
  const changed = changedCodeFiles(result.diff);
  const pairs: CochangePair[] = (
    hist ??
    historyAtBase(
      mined,
      pr,
      changed.map((c) => c.path),
    )
  ).pairs;
  const rankings = rankAll({
    changed,
    baseFiles: result.baseFiles,
    affected: result.impact.affected.map((a) => ({
      symbolId: a.symbolId,
      file: a.file,
      depth: a.depth,
    })),
    ahal: result.report.graph.nodes.map((n) => n.ref.file),
    cochange: pairs,
  });
  return {
    changed,
    rankings,
    inputHash: result.report.inputHash,
    selectedTests: [...new Set(result.report.report.tests.selected.map((t) => t.file))].sort(),
    result,
  };
}

/** Runs Stryker for one PR (T1); `evaluation/mutation`, injected so tests and plain runs do not need it. */
export type MutationRunner = (input: {
  clone: string;
  pr: SampledPr;
  result: AnalyzeRepoResult;
}) => Promise<T1Outcome>;

export interface StoreInput {
  repo: BenchRepo;
  run: BacktestRun;
  backtest: ReturnType<typeof toBacktest>;
}

export interface BacktestDeps {
  analyzeRepo: (o: AnalyzeRepoOptions) => Promise<AnalyzeRepoResult>;
  readFile: (path: string) => Promise<string>;
  /** Missing file → null. */
  readOptional: (path: string) => Promise<string | null>;
  writeFile: (path: string, data: string) => Promise<void>;
  mkdir: (path: string) => Promise<void>;
  mutation: () => Promise<MutationRunner>;
  store: (input: StoreInput) => Promise<string>;
  now: () => Date;
  /** Monotonic milliseconds, for timings.json only. */
  clock: () => number;
}

export interface BacktestFlags {
  repo: string;
  clone: string;
  mined: string;
  evaluation: string;
  out?: string;
  prs: string;
  mutation: string;
  split?: string;
  official?: boolean;
  store?: boolean;
  scip?: boolean;
  install?: boolean;
  calibration?: boolean;
}

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

const int = (v: string, name: string, min: number) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be an integer ≥ ${min}`);
  return n;
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const join = (...parts: string[]) => parts.join('/').replace(/\/+/g, '/');

export interface BacktestOutput {
  run: BacktestRun;
  dir: string;
}

export async function runBacktest(
  flags: BacktestFlags,
  deps: BacktestDeps,
  log: (line: string) => void,
): Promise<BacktestOutput> {
  const sampleSize = int(flags.prs, '--prs', 1);
  const mutationSample = int(flags.mutation, '--mutation', 0);
  const scip = flags.scip !== false;
  const install = flags.install === true;
  const split = flags.split ?? 'evaluation';
  if (split !== 'evaluation' && split !== 'fit')
    throw new Error('--split must be evaluation or fit');
  if (flags.official && split !== 'evaluation')
    throw new Error('an official run uses the evaluation split');
  const repo = await benchRepo(flags, deps);

  const prereg = preregistrationStatus(
    await deps.readFile(join(flags.evaluation, 'preregistration.md')),
    await deps.readOptional(join(flags.evaluation, 'preregistration.sha256')),
  );
  if (flags.official) assertOfficialAllowed(prereg);

  const mined = await minedFor(flags, repo, deps);

  const config: RunConfig = {
    split,
    sampleSize,
    window: DEFAULT_WINDOW,
    scip,
    install,
    mutationSample,
  };
  const windows = splitWindows(mined, config.window);
  const sample = samplePrs(mined, split === 'fit' ? windows.fit : windows.evaluation, sampleSize);
  const meta: RunMeta = {
    repo: repo.name,
    url: repo.url,
    pin: repo.commit,
    minedHead: mined.head,
    official: flags.official === true,
    preregistrationHash: prereg.hash,
    config,
    window: {
      evalStartSeq: windows.evalStartSeq,
      maturityCutoff: windows.maturityCutoff,
      pinCommittedAt: windows.pin.committedAt,
      lineLength: mined.commits.length,
    },
    sample: { eligible: sample.eligible, labelled: sample.labelled, sampled: sample.prs.length },
  };
  log(
    `${repo.name}: ${sample.eligible} PRs in the ${split} window, ${sample.labelled} labelled, replaying ${sample.prs.length} ` +
      `(${meta.official ? 'official' : `exploratory: ${prereg.reason ?? 'no --official flag'}`})`,
  );

  const runner = mutationSample > 0 ? await deps.mutation() : null;
  const outcomes: PrOutcome[] = [];
  const timings: Record<string, { analyzeMs: number; mutationMs: number | null }> = {};
  for (const [i, pr] of sample.prs.entries()) {
    const started = deps.clock();
    const base: PrOutcome = {
      sha: pr.sha,
      baseSha: pr.baseSha,
      seq: pr.seq,
      prNumber: pr.prNumber,
      committedAt: pr.committedAt,
      status: 'failed',
      error: null,
      changed: [],
      labels: labelsFor(mined, pr),
      rankings: null,
      inputHash: null,
      selectedTests: [],
      t1: null,
    };
    let outcome: PrOutcome;
    let mutationMs: number | null = null;
    try {
      const replay = await replayPr(deps.analyzeRepo, mined, pr, {
        clone: flags.clone,
        repoFullName: fullNameOf(repo.url),
        scip,
        install,
      });
      outcome = {
        ...base,
        status: 'ok',
        changed: replay.changed.map((c) => c.path).sort(),
        rankings: replay.rankings,
        inputHash: replay.inputHash,
        selectedTests: replay.selectedTests,
      };
      // T1 on the first `mutationSample` PRs of the sample order that replayed.
      if (runner && outcomes.filter((o) => o.t1 !== null).length < mutationSample) {
        const t0 = deps.clock();
        try {
          outcome.t1 = await runner({ clone: flags.clone, pr, result: replay.result });
        } catch (e) {
          outcome.t1 = {
            status: 'failed',
            error: message(e),
            mutants: { total: 0, killed: 0, survived: 0, noCoverage: 0, timeout: 0, other: 0 },
            killingTests: [],
            structural: [],
            durations: null,
            wallMs: 0,
          };
        }
        mutationMs = deps.clock() - t0;
      }
    } catch (e) {
      outcome = { ...base, error: message(e) };
    }
    outcomes.push(outcome);
    const analyzeMs = deps.clock() - started - (mutationMs ?? 0);
    timings[pr.sha] = { analyzeMs: Math.round(analyzeMs), mutationMs };
    log(
      `[${i + 1}/${sample.prs.length}] ${pr.sha.slice(0, 12)} ${outcome.status}${outcome.error ? `: ${outcome.error}` : ''} ` +
        `(${(analyzeMs / 1000).toFixed(1)} s${mutationMs === null ? '' : `, T1 ${outcome.t1?.status} ${(mutationMs / 1000).toFixed(0)} s`})`,
    );
  }

  const run = assembleRun(meta, outcomes);
  const backtest = toBacktest(run, deps.now().toISOString());
  const dir = join(
    flags.out ?? join(flags.evaluation, 'reports'),
    `${repo.name}-${meta.official ? 'official' : 'exploratory'}${split === 'fit' ? '-fit' : ''}-${run.runId}`,
  );
  const notes = [
    `Replayed with \`ahal backtest --repo ${repo.name} --prs ${sampleSize}${split === 'fit' ? ' --split fit' : ''}${mutationSample ? ` --mutation ${mutationSample}` : ''}${scip ? '' : ' --no-scip'}${install ? ' --install' : ''}\`.`,
  ];
  await deps.mkdir(dir);
  await deps.writeFile(join(dir, 'report.md'), renderMarkdown(run, notes));
  await deps.writeFile(join(dir, 'prs.json'), stableJson(run));
  await deps.writeFile(join(dir, 'prs.csv'), renderCsv(run));
  await deps.writeFile(join(dir, 'accuracy.json'), stableJson(backtest));
  await deps.writeFile(
    join(dir, 'timings.json'),
    stableJson({ completedAt: backtest.completedAt, perPr: timings }),
  );
  if (flags.store) log(`stored ${await deps.store({ repo, run, backtest })}`);
  return { run, dir };
}

async function benchRepo(
  flags: Pick<BacktestFlags, 'evaluation' | 'repo'>,
  deps: Pick<BacktestDeps, 'readFile'>,
): Promise<BenchRepo> {
  const repos = parseReposYaml(await deps.readFile(join(flags.evaluation, 'repos.yaml')));
  const repo = repos.find((r) => r.name === flags.repo);
  if (!repo)
    throw new Error(
      `unknown repo ${flags.repo} (repos.yaml has ${repos.map((r) => r.name).join(', ')})`,
    );
  return repo;
}

async function minedFor(
  flags: Pick<BacktestFlags, 'mined'>,
  repo: BenchRepo,
  deps: Pick<BacktestDeps, 'readFile'>,
): Promise<MinedData> {
  const file = JSON.parse(await deps.readFile(flags.mined)) as Partial<MinedData> & {
    format?: string;
  };
  if (file.format !== 'ahal-history/1' || !file.head || !file.commits || !file.links)
    throw new Error(`${flags.mined} is not a history backfill file`);
  const mined: MinedData = { head: file.head, commits: file.commits, links: file.links };
  if (mined.head !== repo.commit)
    throw new Error(
      `${flags.mined} was mined to ${mined.head.slice(0, 12)}, but ${repo.name} is pinned at ${repo.commit.slice(0, 12)}: mine with --head ${repo.commit}`,
    );
  return mined;
}

/** Rows are rewritten every this many PRs, so a long run that stops keeps what it has (rerun to complete). */
export const CALIBRATION_FLUSH_EVERY = 10;

/**
 * `ahal backtest --calibration` (B10, ADR 0020): replays a uniform sample of PRs from both windows (fit share from
 * the fit window, the rest from the evaluation window), each as of its base, and writes one calibration row per PR
 * that replayed: the seven normalised terms and whether the change later needed a fix. Failed replays are listed in
 * the meta file, never written as rows.
 */
export async function runCalibrationDataset(
  flags: BacktestFlags,
  deps: BacktestDeps,
  log: (line: string) => void,
): Promise<{ rows: CalibrationRow[]; failed: number; file: string }> {
  const total = int(flags.prs, '--prs', 2);
  const scip = flags.scip !== false;
  const install = flags.install === true;
  if (flags.official || flags.store || int(flags.mutation, '--mutation', 0) > 0 || flags.split)
    throw new Error('--calibration takes neither --official, --store, --mutation nor --split');
  const repo = await benchRepo(flags, deps);
  const mined = await minedFor(flags, repo, deps);
  const windows = splitWindows(mined, DEFAULT_WINDOW);
  const sizes = splitSizes(total, DEFAULT_WINDOW.fitShare);
  const sample = sampleCalibrationPrs(mined, windows, sizes);
  const dir = flags.out ?? join(flags.evaluation, 'reports', 'b10-calibration');
  const file = join(dir, `${repo.name}.rows.jsonl`);
  await deps.mkdir(dir);
  log(
    `${repo.name}: calibration sample ${sample.prs.length} (fit ${sizes.fit} of ${sample.eligible.fit}, ` +
      `evaluation ${sizes.evaluation} of ${sample.eligible.evaluation}) → ${file}`,
  );
  const rows: CalibrationRow[] = [];
  const failures: { sha: string; error: string }[] = [];
  const flush = () =>
    deps.writeFile(file, rows.map((r) => `${jsonLine(r)}\n`).join(''));
  for (const [i, pr] of sample.prs.entries()) {
    const started = deps.clock();
    try {
      const replay = await replayPr(deps.analyzeRepo, mined, pr, {
        clone: flags.clone,
        repoFullName: fullNameOf(repo.url),
        scip,
        install,
      });
      const risk = replay.result.report!.report.risk;
      rows.push(calibrationRow({ repo: repo.name, pr, risk }));
      log(
        `[${i + 1}/${sample.prs.length}] ${pr.sha.slice(0, 12)} ${pr.split} label ${rows.at(-1)!.label} ` +
          `score ${risk.score} (${((deps.clock() - started) / 1000).toFixed(1)} s)`,
      );
    } catch (e) {
      failures.push({ sha: pr.sha, error: message(e) });
      log(`[${i + 1}/${sample.prs.length}] ${pr.sha.slice(0, 12)} failed: ${message(e)}`);
    }
    if ((i + 1) % CALIBRATION_FLUSH_EVERY === 0) await flush();
  }
  await flush();
  await deps.writeFile(
    join(dir, `${repo.name}.meta.json`),
    stableJson({
      repo: repo.name,
      pin: repo.commit,
      scip,
      install,
      window: DEFAULT_WINDOW,
      eligible: sample.eligible,
      sizes,
      rows: rows.length,
      positives: rows.filter((r) => r.label === 1).length,
      failures,
    }),
  );
  return { rows, failed: failures.length, file };
}

export function addBacktestCommand(
  program: Command,
  io: Io,
  deps: () => Promise<BacktestDeps>,
  failureExitCode: number,
): void {
  program
    .command('backtest')
    .description(
      'Replay a pinned benchmark repository (evaluation/repos.yaml) and compare AHAL with four baselines (B5)',
    )
    .requiredOption('--repo <name>', 'benchmark repository name from repos.yaml')
    .requiredOption(
      '--clone <path>',
      'full local clone of that repository (only temporary worktrees are added)',
    )
    .requiredOption('--mined <file>', 'history backfill --head <pin> output for that repository')
    .option(
      '--evaluation <dir>',
      'the evaluation folder (repos.yaml, preregistration.md)',
      'evaluation',
    )
    .option('--out <dir>', 'where the run folder is written (default <evaluation>/reports)')
    .option('--prs <n>', 'PRs to sample from the evaluation window', '100')
    .option('--split <window>', 'evaluation (results, the default) or fit (diagnosing an iteration)')
    .option(
      '--mutation <n>',
      'PRs to run Stryker on for T1 labels (installs and runs the repo test suite)',
      '0',
    )
    .option('--official', 'require the frozen, hash-locked preregistration')
    .option('--store', 'save the run to backtest_runs (DATABASE_URL, AHAL_BENCH_INSTALLATION)')
    .option('--no-scip', 'skip the type-aware base index')
    .option('--install', 'install dependencies before indexing (executes the repo package manager)')
    .option(
      '--calibration',
      'write the B10 calibration dataset instead (uniform sample of both windows; --prs is the total)',
    )
    .action(async (flags: BacktestFlags) => {
      try {
        if (flags.calibration) {
          const { rows, failed, file } = await runCalibrationDataset(flags, await deps(), io.err);
          io.out(
            `${rows.length} rows (${rows.filter((r) => r.label === 1).length} positive), ${failed} failed → ${file}`,
          );
          return;
        }
        const { run, dir } = await runBacktest(flags, await deps(), io.err);
        const ahal = run.summary.primary.find((m) => m.method === 'ahal');
        io.out(
          `${run.runId}: ${run.summary.scored} scored, ${run.summary.failed} failed; ahal recall@25 ${((ahal?.recall[25] ?? 0) * 100).toFixed(1)} %, ` +
            `stop rule ${run.summary.stopRule.triggered ? 'TRIGGERED' : 'met'} → ${dir}`,
        );
      } catch (e) {
        io.err(`error: ${message(e)}`);
        return io.exit(failureExitCode);
      }
    });
}
