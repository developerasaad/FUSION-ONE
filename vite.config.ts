// Copyright (c) 2026 developerasaad
// All rights reserved.

/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

// ---------------------------------------------------------------------------
// FUSIONONE — Vite + React SPA
//
// ONE local runtime: the Vite development server on port 3000, a fully
// independent origin from the FUSION ONE Go server (http://localhost:3001).
// The SPA talks to the Go API DIRECTLY on the explicitly configured
// VITE_API_BASE_URL (see src/platform/api/config.ts) — there is NO dev-server
// proxy, no path rewriting, no same-origin transformation. No Supabase from
// the browser.
// ---------------------------------------------------------------------------

// Validate the one required frontend runtime value BEFORE the dev server or
// a production build starts: a missing or malformed API base URL is a hard
// startup failure, never a silent window.location guess. (Vitest runs in
// `test` mode where tests supply their own values.)
function requireApiBaseUrl(mode: string, envDir: string): void {
  if (mode === 'test') return
  const env = loadEnv(mode, envDir, '')
  const raw = (env.VITE_API_BASE_URL ?? process.env.VITE_API_BASE_URL ?? '').trim()
  if (raw === '') {
    throw new Error(
      'VITE_API_BASE_URL is not configured. Set it to the backend origin, e.g. VITE_API_BASE_URL=http://localhost:3001',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`VITE_API_BASE_URL is not a valid URL: ${raw}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`VITE_API_BASE_URL must use http(s): ${raw}`)
  }
}

export default defineConfig(({ mode }) => {
  requireApiBaseUrl(mode, __dirname)
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    server: {
      port: 3000,
      strictPort: true,
      host: '0.0.0.0',
      // The sandbox preview is served through a platform gateway. Both host
      // families have been observed in the wild: *.space-z.ai / *.z.ai and the
      // Alibaba-FC gateway host (*.cn-hongkong-vpc.fcapp.run) — allow both so
      // the gateway never gets a "Blocked request" 403 from the dev server.
      allowedHosts: [
        '.space-z.ai',
        '.z.ai',
        'ws-edc-b-beddbd-ifbijxckew.cn-hongkong-vpc.fcapp.run',
        '.fcapp.run',
      ],
      watch: {
        // Ignore the sandbox-provided trees that live next to the project
        // (skills/ is re-extracted from ~10k files on every boot; upload/ is
        // an OSS mount) so the dev-server watcher never crawls them.
        // .toolchain/ holds the Go distribution (~15k files) and its caches
        // — without this ignore the watcher exhausts the sandbox inotify
        // limit (8192) and the dev server crashes with ENOSPC.
        // reimplementation/ holds planning documents. (The retired
        // reference/ and archive/ snapshots were removed — git history is
        // the archive.)
        ignored: [
          '**/database/**',
          '**/skills/**',
          '**/upload/**',
          '**/.toolchain/**',
          '**/reimplementation/**',
        ],
      },
      // NO proxy: the SPA reaches the Go server directly on its own origin
      // (VITE_API_BASE_URL). A reverse proxy that terminates TLS in front
      // of either process is infrastructure, not a frontend concern.
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      chunkSizeWarningLimit: 1600,
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom', 'react-router'],
            'vendor-query': ['@tanstack/react-query'],
          },
        },
      },
    },
    optimizeDeps: {
      // The workspace root contains non-app directories (database/,
      // skills/) — never let the dep scanner crawl them.
      entries: ['index.html', 'src/**/*'],
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      env: {
        // The central config module resolves the API base at import time;
        // tests that exercise resolution pass explicit values to the pure
        // resolver instead.
        VITE_API_BASE_URL: 'http://localhost:3001',
      },
    },
  }
})
