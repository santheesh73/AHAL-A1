// The `ahal` CLI. `analyze` and `index` are B2 (`analyze` prints the B4 prediction report), `history` is B3 and
// `backtest` is B5, `outcomes export` is B8, operator commands (`dlq`, `data delete`, `reprocess`) are B9,
// `calibration` is B10.
import { readFile, writeFile } from 'node:fs/promises';

import { Command } from 'commander';

import { canonicalJson } from '@ahal/core-graph';
import { historyAtBase, historyInputOf } from '@ahal/history';
import type {
  AnalyzeRepoOptions,
  AnalyzeRepoResult,
  IndexedRepo,
  IndexOptions,
} from '@ahal/indexer';

import { loadBacktestDeps } from './backtest-deps.js';
import { addBacktestCommand, type BacktestDeps } from './backtest.js';
import {
  addCalibrationCommands,
  loadCalibrationDeps,
  type CalibrationDeps,
} from './calibration.js';
import { addHistoryCommands, loadHistoryDeps, readMined, type HistoryDeps } from './history.js';
import { addOpsCommands, loadOpsDeps, type OpsDeps } from './ops.js';
import { addOutcomesCommands, loadOutcomesDeps, type OutcomesDeps } from './outcomes.js';
import { reportJson, reportText, timingsText } from './report.js';

export const NOT_IMPLEMENTED_EXIT_CODE = 2;
export const FAILURE_EXIT_CODE = 1;

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

/** The I/O the commands need; tests inject fakes, bin.ts loads the real indexer on first use. */
export interface Deps {
  analyzeRepo: (options: AnalyzeRepoOptions) => Promise<AnalyzeRepoResult>;
  indexCommit: (
    repo: string,
    commit: string,
    options: Partial<IndexOptions>,
  ) => Promise<IndexedRepo>;
  writeFile: (path: string, data: string) => Promise<void>;
  /** `history …` commands (B3), loaded on first use. */
  history: () => Promise<HistoryDeps>;
  /** `backtest` (B5), loaded on first use. */
  backtest: () => Promise<BacktestDeps>;
  /** `outcomes export` (B8), loaded on first use. */
  outcomes: () => Promise<OutcomesDeps>;
  /** Operator commands (B9: `dlq`), loaded on first use. */
  ops: () => Promise<OpsDeps>;
  /** `calibration …` (B10), loaded on first use. */
  calibration: () => Promise<CalibrationDeps>;
}

/** Loads the indexer lazily so `ahal --help` does not pay for the wasm runtime and git tooling. */
export const defaultDeps: Deps = {
  analyzeRepo: async (o) => (await import('@ahal/indexer')).analyzeRepo(o),
  indexCommit: async (repo, commit, options) => {
    const indexer = await import('@ahal/indexer');
    return indexer.indexCommit(repo, commit, options);
  },
  writeFile: (path, data) => writeFile(path, data),
  history: () =>
    loadHistoryDeps(
      (path) => readFile(path, 'utf8'),
      (path, data) => writeFile(path, data),
    ),
  backtest: loadBacktestDeps,
  outcomes: loadOutcomesDeps,
  ops: loadOpsDeps,
  calibration: loadCalibrationDeps,
};

const INSTALL_WARNING =
  'warning: --install runs the repository package manager (and its scripts and plugins) on this machine. ' +
  'Only use it on code you trust.';

interface AnalyzeFlags {
  repo: string;
  base: string;
  head: string;
  json?: boolean;
  install?: boolean;
  scip?: boolean;
  maxDepth?: string;
  repoName?: string;
  history?: string;
  pr?: string;
}

interface IndexFlags {
  repo: string;
  commit: string;
  out?: string;
  install?: boolean;
  scip?: boolean;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function buildProgram(version: string, io: Io, deps: Deps = defaultDeps): Command {
  const program = new Command('ahal')
    .description('AHAL — predict what a pull request will break')
    .version(version, '-v, --version')
    .configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) })
    .exitOverride();

  program
    .command('analyze')
    .description('Compute the structural blast radius of a diff in a local git repository')
    .requiredOption(
      '--repo <path>',
      'path of a local git repository (read-only apart from temporary git worktrees, removed afterwards)',
    )
    .requiredOption('--base <rev>', 'base revision (sha, branch or tag)')
    .requiredOption('--head <rev>', 'head revision')
    .option('--json', 'print the canonical JSON report instead of text')
    .option('--install', 'install dependencies first (executes the repo package manager)')
    .option('--no-scip', 'skip the type-aware (scip-typescript) base index')
    .option('--max-depth <n>', 'traversal depth cap, 1..6', '6')
    .option(
      '--repo-name <owner/name>',
      'GitHub name, for evidence links in the report',
      'local/repo',
    )
    .option(
      '--history <file>',
      'mined history (history backfill --out), read strictly before --base',
    )
    .option('--pr <n>', 'pull request number shown in the report', '1')
    .action(async (flags: AnalyzeFlags) => {
      const maxDepth = Number(flags.maxDepth);
      if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 6) {
        io.err('error: --max-depth must be an integer from 1 to 6');
        return io.exit(FAILURE_EXIT_CODE);
      }
      const prNumber = Number(flags.pr ?? '1');
      if (!Number.isInteger(prNumber) || prNumber < 1) {
        io.err('error: --pr must be a positive integer');
        return io.exit(FAILURE_EXIT_CODE);
      }
      const repoFullName = flags.repoName ?? 'local/repo';
      if (!/^[\w.-]+\/[\w.-]+$/.test(repoFullName)) {
        io.err('error: --repo-name must look like owner/name');
        return io.exit(FAILURE_EXIT_CODE);
      }
      const historyFile = flags.history;
      if (flags.install) io.err(INSTALL_WARNING);
      try {
        const result = await deps.analyzeRepo({
          repo: flags.repo,
          base: flags.base,
          head: flags.head,
          maxDepth,
          ...(flags.install ? { install: true } : {}),
          ...(flags.scip === false ? { scip: false } : {}),
          report: {
            repoFullName,
            prNumber,
            ...(historyFile
              ? {
                  history: async ({ baseSha, changedFiles }) => {
                    const d = await deps.history();
                    const mined = await readMined(d, historyFile);
                    const base = mined.commits.find((c) => c.sha === baseSha);
                    if (!base)
                      throw new Error(
                        `the base commit ${baseSha.slice(0, 12)} is not in ${historyFile}: mine history up to it first`,
                      );
                    // The same reader as the backtest: strictly before the base, in time and on the line.
                    const h = historyAtBase(
                      mined,
                      { baseSha, baseCommittedAt: base.committedAt, seq: base.seq + 1 },
                      changedFiles,
                    );
                    return {
                      history: historyInputOf(h, changedFiles),
                      commitCount: h.view.commitCount,
                    };
                  },
                }
              : {}),
          },
        });
        io.out(flags.json ? reportJson(result) : reportText(result));
        io.err(timingsText(result.timings));
      } catch (e) {
        io.err(`error: ${message(e)}`);
        return io.exit(FAILURE_EXIT_CODE);
      }
    });

  program
    .command('index')
    .description('Index one commit of a local git repository into a graph snapshot')
    .requiredOption(
      '--repo <path>',
      'path of a local git repository (read-only apart from temporary git worktrees, removed afterwards)',
    )
    .requiredOption('--commit <rev>', 'revision to index')
    .option('--out <file>', 'write the canonical snapshot JSON here')
    .option('--install', 'install dependencies first (executes the repo package manager)')
    .option('--no-scip', 'skip scip-typescript (syntactic tier only)')
    .action(async (flags: IndexFlags) => {
      if (flags.install) io.err(INSTALL_WARNING);
      try {
        const indexed = await deps.indexCommit(flags.repo, flags.commit, {
          ...(flags.install ? { install: true } : {}),
          ...(flags.scip === false ? { scip: false } : {}),
        });
        if (flags.out) await deps.writeFile(flags.out, canonicalJson(indexed.snapshot));
        const s = indexed.stats;
        io.out(
          `indexed ${indexed.snapshot.commitSha.slice(0, 12)}: ${s.sourceFiles} files, ${s.symbols} symbols, ` +
            `${s.edges} edges (${s.unresolvedEdges} unresolved), type-aware: ${s.scipRan && s.scipOk ? 'yes' : 'no'}`,
        );
        io.err(`timings: total ${indexed.timings.totalMs.toFixed(0)} ms`);
      } catch (e) {
        io.err(`error: ${message(e)}`);
        return io.exit(FAILURE_EXIT_CODE);
      }
    });

  addHistoryCommands(program, io, deps.history, FAILURE_EXIT_CODE);

  addBacktestCommand(program, io, deps.backtest, FAILURE_EXIT_CODE);

  addOutcomesCommands(program, io, deps.outcomes, FAILURE_EXIT_CODE);

  addOpsCommands(program, io, deps.ops, FAILURE_EXIT_CODE);

  addCalibrationCommands(program, io, deps.calibration, FAILURE_EXIT_CODE);
  return program;
}
