// `pnpm depcruise`: architecture rules from tooling/dependency-cruiser.cjs.
// frontend/ is included automatically once a frontend session scaffolds it (F0).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const targets = ['backend', 'shared', 'evaluation', 'actions'].filter((dir) =>
  existsSync(new URL(dir, root)),
);
if (existsSync(new URL('frontend/package.json', root))) targets.push('frontend');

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
