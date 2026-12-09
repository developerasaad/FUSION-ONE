// Copyright (c) 2026 developerasaad
// All rights reserved.

// Shared-core test runner. The core is deliberately platform-neutral: every
// module in packages/core/src is pure TypeScript with no DOM, window,
// document, React, React Native, Expo or Tauri dependency — so the tests
// run in the plain node environment.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
  },
})
