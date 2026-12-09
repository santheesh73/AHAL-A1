// `ahal outcomes export` (B8 → B10): the outcome windows of every prediction of a merged PR, as JSON lines for
// calibration. Reads DATABASE_URL; writes nothing to the database.
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';

import type { Command } from 'commander';

export interface OutcomesDeps {
  /** Writes the export to `out`; returns the number of lines. */
  exportOutcomes(options: {
    out: string;
    installationId?: string;
    repoId?: string;
    closedOnly?: boolean;
  }): Promise<number>;
}

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

interface ExportFlags {
  out: string;
  installation?: string;
  repo?: string;
  closedOnly?: boolean;
}

/** Real deps: Postgres from DATABASE_URL, the file written as the lines come. */
export async function loadOutcomesDeps(): Promise<OutcomesDeps> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('outcomes export needs DATABASE_URL');
  const [{ createDb }, { exportOutcomes }] = await Promise.all([
    import('@ahal/db'),
    import('@ahal/outcomes'),
  ]);
  return {
    async exportOutcomes({ out, ...filter }) {
      const db = createDb(url, { max: 1 });
      const file = createWriteStream(out, { encoding: 'utf8' });
      try {
        return await exportOutcomes(db, {
          ...filter,
          write: async (line) => {
            if (!file.write(line)) await once(file, 'drain');
          },
        });
      } finally {
        file.end();
        await once(file, 'finish');
        await db.close();
      }
    },
  };
}

export function addOutcomesCommands(
  program: Command,
  io: Io,
  deps: () => Promise<OutcomesDeps>,
  failureExitCode: number,
): void {
  const outcomes = program.command('outcomes').description('outcome tracking (B8)');
  outcomes
    .command('export')
    .description(
      'write every outcome window (prediction, outcomes, dismissals) as JSON lines (DATABASE_URL)',
    )
    .requiredOption('--out <file>', 'JSONL file to write')
    .option('--installation <id>', 'only this tenant (inst_…); default: every live installation')
    .option('--repo <id>', 'only this repository (repo_…)')
    .option('--closed-only', 'only windows that are closed (final outcomes)')
    .action(async (flags: ExportFlags) => {
      try {
        const n = await (
          await deps()
        ).exportOutcomes({
          out: flags.out,
          ...(flags.installation ? { installationId: flags.installation } : {}),
          ...(flags.repo ? { repoId: flags.repo } : {}),
          ...(flags.closedOnly ? { closedOnly: true } : {}),
        });
        io.out(`${n} outcome window(s) → ${flags.out}`);
      } catch (e) {
        io.err(`error: ${e instanceof Error ? e.message : String(e)}`);
        return io.exit(failureExitCode);
      }
    });
}
