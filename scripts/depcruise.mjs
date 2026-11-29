// `pnpm depcruise`: architecture rules from tooling/dependency-cruiser.cjs.
// frontend/ is included automatically once Antigravity scaffolds it (F0).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const targets = ['backend', 'shared', 'evaluation'];
if (existsSync(new URL('../frontend/package.json', import.meta.url))) targets.push('frontend');

const result = spawnSync(
  'pnpm',
  [
    'exec',
    'depcruise',
    '--config',
    'tooling/dependency-cruiser.cjs',
    ...targets,
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit' },
);
process.exit(result.status ?? 1);
