import { describe, expect, it } from 'vitest';

import { buildProgram, NOT_IMPLEMENTED_EXIT_CODE } from './program.js';

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const program = buildProgram('0.0.0', {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    exit: (code) => {
      throw new Exit(code);
    },
  });
  let code = 0;
  try {
    program.parse(['node', 'ahal', ...args]);
  } catch (e) {
    code = e instanceof Exit ? e.code : (e as { exitCode: number }).exitCode;
  }
  return { out, err, code };
}

describe('ahal CLI', () => {
  it('prints its version', () => {
    expect(run(['--version'])).toMatchObject({ out: ['0.0.0'], code: 0 });
  });

  it.each([
    ['analyze', 'B2'],
    ['backtest', 'B5'],
    ['index', 'B2'],
  ])('%s is a stub that exits 2', (cmd, milestone) => {
    const r = run([cmd, '--repo', 'x']);
    expect(r.code).toBe(NOT_IMPLEMENTED_EXIT_CODE);
    expect(r.err).toEqual([`Not implemented yet (milestone ${milestone})`]);
  });
});
