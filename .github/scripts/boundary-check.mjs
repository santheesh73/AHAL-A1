// Ownership boundary (plan §1 rule 2, §10 boundary.yml):
//   fe/* branches may change only frontend/ (plus pnpm-lock.yaml and docs/agents/api-requests.md);
//   be/* branches may not change frontend/ — except *adding* the two B0 bootstrap files
//   (frontend/AGENTS.md, frontend/README.md); editing them later is a violation.
// CLI: node .github/scripts/boundary-check.mjs <branch> [base-ref]   (default base: origin/main)
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const FE_ALLOWED_OUTSIDE = new Set(['pnpm-lock.yaml', 'docs/agents/api-requests.md']);
export const BE_BOOTSTRAP_FILES = new Set(['frontend/AGENTS.md', 'frontend/README.md']);

/**
 * Returns the files that break the boundary for `branch` (empty = OK).
 * `added` lists files the branch creates (git diff --diff-filter=A).
 */
export function boundaryViolations(branch, files, added = []) {
  if (branch.startsWith('fe/')) {
    return files.filter((f) => !f.startsWith('frontend/') && !FE_ALLOWED_OUTSIDE.has(f));
  }
  if (branch.startsWith('be/')) {
    const created = new Set(added);
    return files.filter(
      (f) => f.startsWith('frontend/') && !(BE_BOOTSTRAP_FILES.has(f) && created.has(f)),
    );
  }
  return [];
}

const gitDiff = (base, ...extra) =>
  execFileSync('git', ['diff', '--name-only', ...extra, `${base}...HEAD`], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

export const changedFiles = (base = 'origin/main') => gitDiff(base);
export const addedFiles = (base = 'origin/main') => gitDiff(base, '--diff-filter=A');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [branch = '', base = 'origin/main'] = process.argv.slice(2);
  const files = changedFiles(base);
  const violations = boundaryViolations(branch, files, addedFiles(base));
  if (violations.length > 0) {
    const rule = branch.startsWith('fe/')
      ? 'fe/* branches may only change frontend/ (plus pnpm-lock.yaml, docs/agents/api-requests.md)'
      : 'be/* branches may not change frontend/ (only adding frontend/AGENTS.md and frontend/README.md is allowed)';
    console.error(`✖ Boundary violation on ${branch}: ${rule}`);
    for (const f of violations) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`✔ ${branch || '(no branch)'}: ${files.length} changed file(s), boundary respected`);
}
