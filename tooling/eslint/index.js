// @ahal/eslint-config — shared flat config for every TypeScript package.
import js from '@eslint/js';
import importX from 'eslint-plugin-import-x';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/generated/**',
      'frontend/**',
      'backend/core/fixtures/**',
      'backend/calibration/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: process.cwd(),
      },
    },
    plugins: { 'import-x': importX },
    settings: { 'import-x/internal-regex': '^@ahal/' },
    rules: {
      'no-console': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'import-x/first': 'error',
      'import-x/no-duplicates': 'error',
      'import-x/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index']],
          'newlines-between': 'always',
          alphabetize: { order: 'asc', caseInsensitive: true },
        },
      ],
    },
  },
  {
    // Determinism (CLAUDE.md rule 6, PRD NFR-07): no clocks or randomness in the pure core.
    files: ['backend/core/**/src/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'Date',
          property: 'now',
          message: 'Core must be deterministic: pass time in as an input.',
        },
        {
          object: 'Math',
          property: 'random',
          message: 'Core must be deterministic: use a seeded PRNG passed in.',
        },
        { object: 'performance', property: 'now', message: 'Core must be deterministic.' },
        { object: 'process', property: 'hrtime', message: 'Core must be deterministic.' },
        { object: 'crypto', property: 'randomUUID', message: 'Core must be deterministic.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Core must be deterministic: `new Date()` reads the wall clock.',
        },
      ],
    },
  },
  {
    // CLIs and scripts talk to the terminal on purpose.
    files: [
      'backend/apps/cli/**',
      '**/scripts/**',
      'scripts/**',
      '.github/scripts/**',
      'evaluation/**',
    ],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['**/*.test.ts', '**/test/**'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
);
