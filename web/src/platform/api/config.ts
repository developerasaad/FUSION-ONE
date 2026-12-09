// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The ONE frontend API base configuration — the WEB PLATFORM BINDING.
 *
 * The canonical resolution, validation, trailing-slash normalization and
 * query-merge semantics live in @fusion-one/core (api/base-url.ts) and
 * are shared by every application target. This module is the web
 * platform's binding only: it reads the build-time environment value
 * (import.meta.env.VITE_API_BASE_URL) and configures the core exactly
 * once at module load. Domain modules keep importing apiUrl/API_BASE from
 * here (paths unchanged); the implementation is the shared canonical one.
 *
 * There is deliberately NO fallback to window.location: a missing or
 * malformed value fails loudly at startup instead of silently guessing
 * the backend (vite.config.ts rejects it before the dev server or a
 * production build even starts; this module's configureApiBase call is
 * the second, runtime-side guard).
 *
 * The configured base URL may carry a query string (e.g.
 * `https://gateway.example/?XTransformPort=3001`): infrastructure routing
 * hints from the deployment's reverse proxy travel with every request —
 * merged centrally in the core, never sprinkled through domain modules.
 *
 * Domain modules know only paths (`/api/sales`, `/api/documents/...`).
 * They never see the base URL, the origin, the proxy, or the browser
 * location.
 */

import { configureApiBase } from '@fusion-one/core'

export { apiBase, apiUrl, resolveApiBaseUrl } from '@fusion-one/core'
export type { ApiBaseUrl } from '@fusion-one/core'

/** The process-wide resolved API base (validated once at module load). */
export const API_BASE = configureApiBase(import.meta.env.VITE_API_BASE_URL)
