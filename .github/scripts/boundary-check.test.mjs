// Dry-run tests for the boundary rule: node --test .github/scripts/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boundaryViolations } from './boundary-check.mjs';

test('fe/* may change frontend/ and the two allowed files', () => {
  assert.deepEqual(
    boundaryViolations('fe/f2-pr-list', [
      'frontend/src/main.tsx',
      'pnpm-lock.yaml',
      'docs/agents/api-requests.md',
    ]),
    [],
  );
});

test('fe/* may not change anything else', () => {
  assert.deepEqual(
    boundaryViolations('fe/f1', [
      'frontend/a.ts',
      'shared/contracts/src/endpoints.ts',
      'backend/apps/api/src/app.ts',
    ]),
    ['shared/contracts/src/endpoints.ts', 'backend/apps/api/src/app.ts'],
  );
});

test('be/* may change anything except frontend/', () => {
  assert.deepEqual(
    boundaryViolations('be/b0-foundation', [
      'backend/x.ts',
      'shared/contracts/Contract.md',
      'frontend/AGENTS.md',
    ]),
    ['frontend/AGENTS.md'],
  );
  assert.deepEqual(boundaryViolations('be/b1', ['backend/core/parser/src/index.ts']), []);
});

test('be/* may add the two B0 bootstrap files but never edit them', () => {
  const files = ['backend/a.ts', 'frontend/AGENTS.md', 'frontend/README.md'];
  assert.deepEqual(
    boundaryViolations('be/b0-foundation', files, ['frontend/AGENTS.md', 'frontend/README.md']),
    [],
  );
  assert.deepEqual(boundaryViolations('be/b3', ['frontend/AGENTS.md'], []), ['frontend/AGENTS.md']);
  assert.deepEqual(boundaryViolations('be/b3', ['frontend/src/x.ts'], ['frontend/src/x.ts']), [
    'frontend/src/x.ts',
  ]);
});

test('other branches are not restricted', () => {
  assert.deepEqual(boundaryViolations('main', ['frontend/a.ts', 'backend/b.ts']), []);
  assert.deepEqual(boundaryViolations('frontend-fix', ['backend/b.ts']), []);
});
