// `pnpm contracts:build`: regenerate openapi.yaml, generated/ types and endpoints.json; validate mocks.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { checkContractMd } from './lib/contract-md.js';
import { validateAllMocks } from './lib/mocks.js';
import { renderOutputs } from './lib/outputs.js';
import { PKG_ROOT } from './lib/paths.js';

const outputs = await renderOutputs();
for (const [file, content] of Object.entries(outputs)) {
  const target = join(PKG_ROOT, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  console.log(`wrote ${file}`);
}

const problems = [...validateAllMocks(), ...checkContractMd()];
if (problems.length > 0) {
  console.error(`\n✖ ${problems.length} contract problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('✔ every mock validates against its schema; Contract.md matches the registry');
