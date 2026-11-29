// The `ahal` CLI. Every command is a stub until its milestone; stubs exit with code 2.
import { Command } from 'commander';

export const NOT_IMPLEMENTED_EXIT_CODE = 2;

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

const COMMANDS = [
  {
    name: 'analyze',
    summary: 'Analyse a diff against a local repo and print the prediction report',
    milestone: 'B2',
  },
  {
    name: 'backtest',
    summary: 'Replay a benchmark repo with a time cutoff and print recall@k',
    milestone: 'B5',
  },
  { name: 'index', summary: 'Index a commit into a graph snapshot', milestone: 'B2' },
] as const;

export function buildProgram(version: string, io: Io): Command {
  const program = new Command('ahal')
    .description('AHAL — predict what a pull request will break')
    .version(version, '-v, --version')
    .configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) })
    .exitOverride();
  for (const c of COMMANDS) {
    program
      .command(c.name)
      .description(`${c.summary} (milestone ${c.milestone})`)
      .allowUnknownOption()
      .allowExcessArguments()
      .action(() => {
        io.err(`Not implemented yet (milestone ${c.milestone})`);
        io.exit(NOT_IMPLEMENTED_EXIT_CODE);
      });
  }
  return program;
}
