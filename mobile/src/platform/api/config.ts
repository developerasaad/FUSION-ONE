// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The ONE mobile API base configuration — the MOBILE PLATFORM BINDING.
 *
 * The canonical resolution, validation, trailing-slash normalization and
 * query-merge semantics live in @fusion-one/core (api/base-url.ts) and are
 * shared with the web target. This module is the Expo application's
 * binding only: it reads the build-time environment value
 * (EXPO_PUBLIC_API_BASE_URL — Expo's public-env convention) and configures
 * the core exactly once at module load. Domain modules keep importing
 * apiUrl/API_BASE from here (paths unchanged).
 *
 * Same contract as the web binding: there is deliberately NO fallback to a
 * device location — a missing or malformed value fails loudly at startup.
 * The configured base URL may carry a query string (infrastructure routing
 * hints); the core merges it centrally with every request.
 */
import { configureApiBase } from '@fusion-one/core'

export { apiBase, apiUrl, resolveApiBaseUrl } from '@fusion-one/core'
export type { ApiBaseUrl } from '@fusion-one/core'

/** The app-wide resolved API base (validated once at module load). */
export const API_BASE = configureApiBase(process.env.EXPO_PUBLIC_API_BASE_URL)
