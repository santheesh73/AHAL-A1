// CI: actions/dist must be what `pnpm --filter @ahal/actions build` produces from actions/src (it is committed
// because GitHub runs actions straight from the repository).
import { execFileSync } from 'node:child_process';

const run = (cmd, args) =>
  execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString();
run('pnpm', ['run', 'build']);
const changed = run('git', ['status', '--porcelain', '--', 'dist']).trim();
if (changed) {
  process.stderr.write(
    `actions/dist is stale; run \`pnpm --filter @ahal/actions build\` and commit:\n${changed}\n`,
  );
  process.exit(1);
}
process.stdout.write('actions/dist is up to date\n');
