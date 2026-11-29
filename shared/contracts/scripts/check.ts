// `pnpm contracts:check`: like build, but writes nothing and fails if a committed output would change,
// if a mock is missing, unregistered or invalid, or if Contract.md and the registry disagree.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { checkContractMd } from './lib/contract-md.js';
import { validateAllMocks } from './lib/mocks.js';
import { renderOutputs } from './lib/outputs.js';
import { PKG_ROOT } from './lib/paths.js';

const problems: string[] = [];
const tmp = mkdtempSync(join(tmpdir(), 'ahal-contracts-'));
try {
  const outputs = await renderOutputs();
  for (const [file, content] of Object.entries(outputs)) {
    const fresh = join(tmp, file);
    mkdirSync(dirname(fresh), { recursive: true });
    writeFileSync(fresh, content);
    const committed = join(PKG_ROOT, file);
    if (!existsSync(committed)) problems.push(`${file} is missing; run pnpm contracts:build`);
    else if (readFileSync(committed, 'utf8') !== content)
      problems.push(`${file} is stale; run pnpm contracts:build`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
problems.push(...validateAllMocks(), ...checkContractMd());

if (problems.length > 0) {
  console.error(`✖ contracts:check failed with ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('✔ contracts:check passed — outputs up to date, mocks valid, Contract.md in sync');
