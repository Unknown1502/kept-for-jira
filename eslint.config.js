// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import eslintConfigPrettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

/**
 * Architecture boundaries are enforced mechanically, not by convention:
 *   domain       -> may import only domain
 *   application  -> may import domain + application (ports); never Forge, infrastructure, functions
 *   infrastructure/functions -> may import inward layers and Forge packages
 * Business rules therefore cannot leak into Forge adapters or UI, and the pure domain stays
 * testable without any Forge runtime.
 */
const forbidLayers = (layers) =>
  layers.map((layer) => ({
    group: [`**/${layer}`, `**/${layer}/**`],
    message: `This layer must not depend on '${layer}'. Depend inward via ports instead.`,
  }));

export default defineConfig([
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'coverage/**',
      '.forge/**',
      '.aqg/**',
      'preview/**',
      '.playwright-mcp/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: false, allowNullish: false },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // The strict preset bans `!`; with noUncheckedIndexedAccess a documented `as T` on an index
      // that is provably in range is the accepted alternative, so this stylistic rule must not
      // push us back to `!`.
      '@typescript-eslint/non-nullable-type-assertion-style': 'off',
      // Logs must go through the redacting logger (correlation ids, no ARR / PII).
      'no-console': 'error',
    },
  },
  {
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...forbidLayers(['application', 'infrastructure', 'functions', 'frontend']),
            {
              group: ['@forge/*', 'node:*'],
              message: 'The domain must stay pure: no Forge or Node imports.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/application/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...forbidLayers(['infrastructure', 'functions', 'frontend']),
            { group: ['@forge/*'], message: 'Use a port; Forge APIs belong in infrastructure.' },
          ],
        },
      ],
    },
  },
  {
    // Handlers are thin adapters. Until the redacting logger lands (observability slice) they are
    // the only place a log line may be emitted directly.
    files: ['src/functions/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['tests/**/*.ts', 'vitest.config.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
    rules: { 'no-console': 'off' },
  },
  eslintConfigPrettier,
]);
