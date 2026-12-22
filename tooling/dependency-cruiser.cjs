// Architecture rules (implementation plan Section 4 "Dependency rules", PRD FR-24).
// Run with `pnpm depcruise`. Every rule is `error`: a violation fails CI.

/** Matches an npm package by name, whether resolved into node_modules or left unresolved. */
const pkg = (names) => [`^(${names})`, `(^|/)node_modules/(${names})`];

/** Backend workspace packages core must never import (matched by name even when unresolvable). */
const BACKEND_PACKAGES =
  '^@ahal/(db|github|history|indexer|outcomes|llm|api|worker|cli|config|observability|queues|errors)(/|$)';

const NODE_IO_BUILTINS =
  '^(node:)?(fs|fs/promises|net|http|https|http2|child_process|dgram|worker_threads|cluster|dns|tls|inspector)$';

// Database, queue, HTTP/network and process clients that core must never touch.
const IO_PACKAGES =
  'pg|postgres|drizzle-orm|ioredis|redis|bullmq|@octokit/|undici|axios|node-fetch|got|ky|execa|simple-git|testcontainers|@testcontainers/|fastify|@fastify/|pino|@sourcegraph/scip-typescript';

// LLM SDKs (B0 prompt, rule `llm-sdk-isolated`).
const LLM_SDKS =
  'openai|@anthropic-ai/|@google/genai|@google/generative-ai|ai$|ai/|@ai-sdk/|cohere-ai|@mistralai/|groq-sdk';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'core-is-pure',
      comment:
        'backend/core/* is the deterministic engine: no adapters, apps, backend/lib, or I/O node built-ins.',
      severity: 'error',
      from: { path: '^backend/core/' },
      to: {
        path: ['^backend/(adapters|apps|lib)/', BACKEND_PACKAGES, NODE_IO_BUILTINS],
      },
    },
    {
      name: 'core-no-io-packages',
      comment:
        'backend/core/* may not import database, queue, network, git or HTTP-server packages.',
      severity: 'error',
      from: { path: '^backend/core/' },
      to: { path: pkg(IO_PACKAGES) },
    },
    {
      name: 'core-contracts-types-only',
      comment: 'backend/core/* may import only *types* from @ahal/contracts.',
      severity: 'error',
      from: { path: '^backend/core/' },
      to: { path: '^shared/contracts/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'llm-sdk-isolated',
      comment: 'Only backend/adapters/llm may import an LLM SDK.',
      severity: 'error',
      from: { pathNot: '^backend/adapters/llm/' },
      to: { path: pkg(LLM_SDKS) },
    },
    {
      name: 'adapters-not-to-apps',
      comment: 'Adapters may import core, contracts and backend/lib — never apps.',
      severity: 'error',
      from: { path: '^backend/adapters/' },
      to: { path: '^backend/apps/' },
    },
    {
      name: 'lib-not-to-apps-or-adapters',
      comment:
        'backend/lib/* holds shared server utilities used by adapters and apps; it depends on neither.',
      severity: 'error',
      from: { path: '^backend/lib/' },
      to: { path: '^backend/(apps|adapters)/' },
    },
    {
      name: 'backend-not-to-frontend',
      comment: 'Nothing outside frontend/ imports frontend code.',
      severity: 'error',
      from: { pathNot: '^frontend/' },
      to: { path: '^frontend/' },
    },
    {
      name: 'evaluation-allowed-deps',
      comment:
        'evaluation/ may import core, adapters/history and contracts — not apps or other adapters.',
      severity: 'error',
      from: { path: '^evaluation/' },
      to: { path: ['^backend/apps/', '^backend/adapters/(?!history/)', '^backend/lib/'] },
    },
    {
      name: 'contracts-leaf',
      comment: 'shared/contracts/src may import only zod and @asteasolutions/zod-to-openapi.',
      severity: 'error',
      from: { path: '^shared/contracts/src/' },
      to: {
        pathNot: [
          '^shared/contracts/src/',
          '(^|/)node_modules/(zod|@asteasolutions/zod-to-openapi)/',
          '^(zod|@asteasolutions/zod-to-openapi)(/|$)',
        ],
      },
    },
    {
      name: 'frontend-contracts-only',
      comment: 'frontend/ may use @ahal/contracts but nothing in backend/ or evaluation/.',
      severity: 'error',
      from: { path: '^frontend/' },
      to: { path: '^(backend|evaluation)/' },
    },
    {
      name: 'actions-no-backend',
      comment: 'actions/ (the customer-facing GitHub Actions, B11) never imports backend code.',
      severity: 'error',
      from: { path: '^actions/' },
      to: { path: ['^backend/', BACKEND_PACKAGES] },
    },
    {
      name: 'actions-contracts-types-only',
      comment:
        'actions/src may import only *types* from @ahal/contracts (its dist/ runs without node_modules).',
      severity: 'error',
      from: { path: '^actions/src/' },
      to: { path: '^shared/contracts/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'actions-node-builtins-only',
      comment:
        'actions/src runs on the GitHub runner with no install step: Node built-ins and its own files only.',
      severity: 'error',
      from: { path: '^actions/src/' },
      to: { dependencyTypesNot: ['core', 'local', 'type-only'], pathNot: '^actions/src/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      comment: 'Every import must resolve (catches typos and undeclared dependencies).',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path: [
        '(^|/)node_modules/',
        '(^|/)dist/',
        '(^|/)coverage/',
        '(^|/)\\.turbo/',
        '^backend/core/fixtures/',
        // k6 scripts run in the k6 runtime (pinned Docker image), not Node: `k6`, `k6/http`… are its built-ins.
        '^evaluation/load/',
        '^backend/calibration/',
        '^shared/contracts/generated/',
        '\\.d\\.ts$',
      ],
    },
    tsPreCompilationDeps: true,
    // Only for frontend/'s `@/` import alias (docs/frontend-spec.md §4); that tsconfig declares no other paths.
    tsConfig: { fileName: 'frontend/tsconfig.json' },
    combinedDependencies: false,
    preserveSymlinks: false,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['@ahal/source', 'import', 'require', 'node', 'types', 'default'],
      mainFields: ['module', 'main', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.d.ts'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
