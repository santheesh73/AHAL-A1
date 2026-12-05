#!/usr/bin/env node
// `pnpm bench --repo <name> --clone <path> --mined <file> [...]` — forwards to `ahal backtest` (the I/O driver lives
// in backend/apps/cli; this package is the pure harness). Build first: `pnpm --filter @ahal/cli... build`.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const cli = `${root}backend/apps/cli/dist/bin.js`;
if (!existsSync(cli)) {
  console.error('error: build the CLI first: pnpm --filter @ahal/cli... build');
  process.exit(1);
}
const args = process.argv.slice(2);
const hasEvaluation = args.some((a) => a === '--evaluation' || a.startsWith('--evaluation='));
const result = spawnSync(
  process.execPath,
  [cli, 'backtest', ...(hasEvaluation ? [] : ['--evaluation', `${root}evaluation`]), ...args],
  { stdio: 'inherit' },
);
process.exit(result.status ?? 1);
