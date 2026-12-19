// `pnpm ci`: the same gate CI runs, in order, stopping at the first failure.
import { spawnSync } from 'node:child_process';

const steps = [
  'lint',
  'typecheck',
  'depcruise',
  'contracts:check',
  'test',
  'build',
  'actions:check',
];
for (const step of steps) {
  console.log(`\n▶ pnpm ${step}`);
  const { status } = spawnSync('pnpm', ['run', step], { stdio: 'inherit' });
  if (status !== 0) {
    console.error(`\n✖ pnpm ${step} failed (exit ${status}); stopping.`);
    process.exit(status ?? 1);
  }
}
console.log(`\n✔ ci passed: ${steps.join(' → ')}`);
