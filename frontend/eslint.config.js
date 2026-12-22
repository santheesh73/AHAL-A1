// @ahal/web lint: the shared @ahal/eslint-config plus browser, React, a11y and TanStack rules.
import pluginQuery from '@tanstack/eslint-plugin-query';
import pluginRouter from '@tanstack/eslint-plugin-router';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

import ahal from '@ahal/eslint-config';

export default [
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'public/mockServiceWorker.js',
      'src/routeTree.gen.ts',
      // shadcn/ui primitives, copied from the shadcn registry (see src/components/ui/README.md).
      'src/components/ui/**',
    ],
  },
  ...ahal,
  ...pluginQuery.configs['flat/recommended'],
  ...pluginRouter.configs['flat/recommended'],
  reactHooks.configs.flat.recommended,
  jsxA11y.flatConfigs.strict,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      // Hard rule: one network door (FRONTEND-KICKOFF-CC §3.3).
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the typed client in src/lib/api.ts.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'window', property: 'fetch', message: 'Use the typed client in src/lib/api.ts.' },
        {
          object: 'globalThis',
          property: 'fetch',
          message: 'Use the typed client in src/lib/api.ts.',
        },
      ],
      // Spec §4: no default exports except route files.
      'no-restricted-exports': [
        'error',
        {
          restrictDefaultExports: {
            direct: true,
            named: true,
            defaultFrom: true,
            namedFrom: true,
            namespaceFrom: true,
          },
        },
      ],
      // Router file routes pass `Route` objects whose methods are bound.
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    // TanStack Router's control flow throws redirect() / notFound(); allow exactly those two types.
    files: ['src/routes/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/only-throw-error': [
        'error',
        {
          allow: [
            { from: 'package', package: '@tanstack/router-core', name: ['Redirect', 'NotFoundError'] },
          ],
        },
      ],
    },
  },
  {
    files: ['src/lib/api.ts'],
    rules: { 'no-restricted-globals': 'off', 'no-restricted-properties': 'off' },
  },
  {
    files: ['*.config.ts', '*.config.js', 'e2e/**'],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-restricted-exports': 'off' },
  },
  {
    files: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'e2e/**'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
];
