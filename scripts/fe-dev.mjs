// `pnpm fe:dev`: run the frontend dev server, or explain that it isn't scaffolded yet.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (!existsSync(new URL('../frontend/package.json', import.meta.url))) {
  console.log('Frontend not scaffolded yet (Antigravity milestone F0)');
  process.exit(0);
}
const result = spawnSync('pnpm', ['--filter', '@ahal/web', 'dev', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { VITE_API_MODE: 'mock', ...process.env },
});
process.exit(result.status ?? 1);
