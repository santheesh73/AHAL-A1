// `ahal calibration publish|list|activate` (B10, ADR 0020): put the weights `ahal-calibration fit` wrote into
// `calibration_runs`, where the worker resolves them per repository. Reads DATABASE_URL.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Command } from 'commander';

import type { CalibrationRun, PublishResult } from '@ahal/db';

import { fullNameOf, parseReposYaml } from './backtest.js';

export interface CalibrationDeps {
  publish(
    file: unknown,
    options: { repoKey: (repo: string) => string; activate: boolean; allowUncalibrated: boolean },
  ): Promise<PublishResult>;
  list(): Promise<CalibrationRun[]>;
  activate(version: string, options: { allowUncalibrated: boolean }): Promise<void>;
  readFile(path: string): Promise<string>;
}

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

/** Real deps: Postgres from DATABASE_URL, one short-lived pool per command. */
export async function loadCalibrationDeps(): Promise<CalibrationDeps> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('calibration commands need DATABASE_URL');
  const dbm = await import('@ahal/db');
  const withDb = async <T>(f: (db: ReturnType<typeof dbm.createDb>) => Promise<T>): Promise<T> => {
    const db = dbm.createDb(url, { max: 1 });
    try {
      return await f(db);
    } finally {
      await db.close();
    }
  };
  return {
    publish: (file, options) => withDb((db) => dbm.publishCalibration(db, file, options)),
    list: () => withDb((db) => dbm.listCalibrations(db)),
    activate: (version, options) => withDb((db) => dbm.activateCalibration(db, version, options)),
    readFile: (path) => readFile(path, 'utf8'),
  };
}

/**
 * A weights entry names its repository as the dataset did: a benchmark name from repos.yaml, or owner/name (rows
 * converted from `outcomes export`). The worker looks weights up by owner/name.
 */
export function repoKeyResolver(reposYaml: string | null): (repo: string) => string {
  const byName = new Map(
    (reposYaml === null ? [] : parseReposYaml(reposYaml)).map((r) => [r.name, fullNameOf(r.url)]),
  );
  return (repo) => {
    if (/^[\w.-]+\/[\w.-]+$/.test(repo)) return repo;
    const full = byName.get(repo);
    if (full === undefined)
      throw new Error(`repository ${repo} is neither owner/name nor a repos.yaml name`);
    return full;
  };
}

const pct = (v: number | null): string => (v === null ? '-' : `${(v * 100).toFixed(1)} %`);

export function addCalibrationCommands(
  program: Command,
  io: Io,
  deps: () => Promise<CalibrationDeps>,
  failureExitCode: number,
): void {
  const fail = (e: unknown): never => {
    io.err(`error: ${e instanceof Error ? e.message : String(e)}`);
    return io.exit(failureExitCode);
  };
  const calibration = program
    .command('calibration')
    .description('published risk weights (B10, DATABASE_URL)');

  calibration
    .command('publish')
    .description('store the weights of an ahal-calibration fit run (idempotent by version)')
    .requiredOption('--in <file>', 'weights.json written by `ahal-calibration fit`')
    .option('--activate', 'make each calibrated entry the active weights for its scope')
    .option(
      '--allow-uncalibrated',
      'with --activate, also activate entries that missed the ECE target',
    )
    .option(
      '--evaluation <dir>',
      'evaluation folder (repos.yaml maps benchmark names)',
      'evaluation',
    )
    .action(
      async (flags: {
        in: string;
        activate?: boolean;
        allowUncalibrated?: boolean;
        evaluation: string;
      }) => {
        try {
          const d = await deps();
          const doc: unknown = JSON.parse(await d.readFile(flags.in));
          const yaml = await d.readFile(join(flags.evaluation, 'repos.yaml')).catch(() => null);
          const r = await d.publish(doc, {
            repoKey: repoKeyResolver(yaml),
            activate: flags.activate === true,
            allowUncalibrated: flags.allowUncalibrated === true,
          });
          for (const v of r.inserted) io.out(`published ${v}`);
          for (const v of r.existing) io.out(`already published ${v}`);
          for (const v of r.activated) io.out(`active ${v}`);
          for (const v of r.notActivated)
            io.out(`not activated ${v} (not calibrated; --allow-uncalibrated to force)`);
        } catch (e) {
          fail(e);
        }
      },
    );

  calibration
    .command('activate')
    .description('make one published version the active weights for its scope')
    .argument('<version>')
    .option('--allow-uncalibrated', 'activate even if the version missed the ECE target')
    .action(async (version: string, flags: { allowUncalibrated?: boolean }) => {
      try {
        await (
          await deps()
        ).activate(version, {
          allowUncalibrated: flags.allowUncalibrated === true,
        });
        io.out(`active ${version}`);
      } catch (e) {
        fail(e);
      }
    });

  calibration
    .command('list')
    .description('every published version, newest first')
    .action(async () => {
      try {
        const runs = await (await deps()).list();
        if (runs.length === 0) io.out('no calibration runs');
        for (const r of runs)
          io.out(
            [
              r.active ? '*' : ' ',
              r.version,
              r.scope === 'repo' ? (r.repoKey ?? '') : 'pooled',
              `ece ${pct(r.ece)}`,
              `held-out ${r.heldOutN}`,
              r.calibrated ? 'calibrated' : 'not calibrated',
              r.createdAt,
            ].join('  '),
          );
      } catch (e) {
        fail(e);
      }
    });
}
