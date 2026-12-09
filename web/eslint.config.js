// Copyright (c) 2026 developerasaad
// All rights reserved.

import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

// Frontend (Vite React + TypeScript) lint scope. The Go server and database
// tools are separate packages with their own gates (Go: gofmt/go vet; db
// tools: node scripts) and are deliberately NOT linted by this config.
export default tseslint.config(
  {
    ignores: [
      'dist',
      'coverage',
      'node_modules',
      // Non-app trees live at the repository root, outside web/ — kept
      // pattern-anchored so the ignore set stays correct in the workspace
      // layout wherever eslint is invoked from.
      '**/database/**',
      '**/download/**',
      '**/agent-ctx/**',
      '**/tool-results/**',
      '**/reimplementation/**',
      '**/server/**',
      '**/skills/**',
      '**/upload/**',
      '**/.toolchain/**',
    ],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    extends: [...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // Established codebase convention: typed mock seams use `any`
      // (narrowing every test double would churn hundreds of lines for
      // zero behavioral value).
      '@typescript-eslint/no-explicit-any': 'off',
      // `_`-prefix marks intentionally-unused bindings (test doubles,
      // destructure-omissions).
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    // Test files: hook-contract tests legitimately call hooks inside
    // callbacks, and assertion helpers use expression statements.
    files: ['src/test/**/*.{ts,tsx}'],
    rules: {
      'react-hooks/rules-of-hooks': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
    },
  },
)
