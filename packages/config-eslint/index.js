// Shared flat ESLint config. Package-level dependency direction is enforced here with
// no-restricted-imports; feature/module isolation, entry points and deep imports are enforced by
// scripts/check-architecture.ts (resolves real paths). See docs/DECISIONS.md (ADR-0007).
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const restrict = (paths, patterns = []) => ['error', { paths, patterns }];
const noFetch = {
  'no-restricted-globals': [
    'error',
    {
      name: 'fetch',
      message:
        'Use generated @erp/api-client functions/hooks; raw fetch is only allowed inside @erp/api-client.',
    },
  ],
};

const serverOnly = [
  { name: '@erp/db', message: 'Server-only package; never import into browser code.' },
  { name: '@erp/db/testing', message: 'Server-only package.' },
  { name: '@erp/api', message: 'Browser code must use @erp/api-client.' },
  { name: 'pg', message: 'Server-only.' },
  { name: 'drizzle-orm', message: 'Server-only.' },
];
const serverOnlyPatterns = [
  { group: ['@nestjs/*', 'drizzle-orm/*', 'fastify', '@fastify/*'], message: 'Server-only.' },
];
const httpClients = [{ name: 'axios', message: 'Use generated @erp/api-client functions/hooks.' }];

export function createConfig() {
  return tseslint.config(
    {
      ignores: [
        '**/node_modules/**',
        '**/dist/**',
        '**/dist-test/**',
        '**/lib/**',
        '**/coverage/**',
        '**/storybook-static/**',
        '**/playwright-report/**',
        '**/test-results/**',
        '**/.turbo/**',
        '**/.local/**',
        '**/src/generated/**',
        '**/test/mocks/generated/**',
        '**/routeTree.gen.ts',
        '**/migrations/**',
        '**/.generated-tmp/**',
      ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node } },
      rules: {
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
        ],
        '@typescript-eslint/consistent-type-imports': [
          'error',
          { fixStyle: 'inline-type-imports' },
        ],
        'no-console': ['error', { allow: ['warn', 'error'] }],
        eqeqeq: ['error', 'smart'],
      },
    },
    // NestJS DI reads constructor parameter types at runtime: those imports must stay value imports.
    {
      files: ['apps/api/src/**/*.ts'],
      rules: { '@typescript-eslint/consistent-type-imports': 'off' },
    },
    {
      files: ['**/*.tsx'],
      plugins: { 'react-hooks': reactHooks },
      languageOptions: { globals: { ...globals.browser } },
      rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
    },
    // --- Dependency direction (spec §2.2) -------------------------------------------------------
    {
      files: ['apps/web/**/*.{ts,tsx}', 'apps/mobile/**/*.{ts,tsx}'],
      languageOptions: { globals: { ...globals.browser } },
      rules: {
        'no-restricted-imports': restrict([...serverOnly, ...httpClients], serverOnlyPatterns),
        ...noFetch,
      },
    },
    {
      files: ['packages/ui/**/*.{ts,tsx}'],
      languageOptions: { globals: { ...globals.browser } },
      rules: {
        'no-restricted-imports': restrict(
          [
            ...serverOnly,
            ...httpClients,
            { name: '@erp/api-client', message: '@erp/ui is presentational: pass data via props.' },
            { name: '@erp/contracts', message: '@erp/ui must not depend on transport types.' },
            { name: '@tanstack/react-query', message: '@erp/ui has no data fetching.' },
          ],
          serverOnlyPatterns,
        ),
        ...noFetch,
      },
    },
    {
      files: ['packages/domain/**/*.ts'],
      rules: {
        'no-restricted-imports': restrict(
          [...serverOnly, { name: 'react', message: '@erp/domain is framework-free.' }],
          [
            ...serverOnlyPatterns,
            { group: ['@erp/*'], message: '@erp/domain depends on no other workspace package.' },
          ],
        ),
        ...noFetch,
      },
    },
    {
      files: ['apps/api/**/*.ts'],
      rules: {
        'no-restricted-imports': restrict([
          {
            name: '@erp/api-client',
            message: 'The backend never depends on generated client hooks.',
          },
          { name: '@erp/ui', message: 'The backend never depends on UI.' },
          { name: 'react', message: 'The backend never depends on React.' },
          ...httpClients,
        ]),
      },
    },
    {
      files: ['packages/contracts/**/*.ts', 'packages/db/**/*.ts'],
      rules: {
        'no-restricted-imports': restrict([
          { name: '@erp/api-client', message: 'Lower layers never depend on the client.' },
          { name: '@erp/ui', message: 'Lower layers never depend on UI.' },
          { name: 'react', message: 'Lower layers never depend on React.' },
        ]),
      },
    },
    // Tests and tooling may log and use test-only helpers.
    {
      files: [
        '**/*.test.{ts,tsx}',
        '**/test/**',
        '**/e2e/**',
        'scripts/**',
        '**/scripts/**',
        '**/src/cli/**',
        '**/*.config.ts',
        '**/.storybook/**',
      ],
      rules: {
        'no-console': 'off',
        'no-restricted-globals': 'off',
        '@typescript-eslint/no-explicit-any': 'off',
      },
    },
  );
}
