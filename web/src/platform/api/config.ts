// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The ONE frontend API base configuration.
 *
 * Every browser→backend request (JSON, uploads, downloads, SSE) is built on
 * the explicit `VITE_API_BASE_URL` value — an absolute origin such as
 * `http://localhost:3001` (local development) or `https://api.example.com`
 * (production). There is deliberately NO fallback to `window.location`:
 * a missing or malformed value fails loudly at startup instead of silently
 * guessing the backend (vite.config.ts rejects it before the dev server or
 * a production build even starts; the module-level resolve below is the
 * second, runtime-side guard).
 *
 * The configured base URL may carry a query string (e.g.
 * `https://gateway.example/?XTransformPort=3001`): infrastructure routing
 * hints from the deployment's reverse proxy travel with every request —
 * merged centrally here, never sprinkled through domain modules.
 *
 * Domain modules know only paths (`/api/sales`, `/api/documents/...`).
 * They never see the base URL, the origin, the proxy, or the browser
 * location.
 */

/** The parsed, validated API base configuration. */
export interface ApiBaseUrl {
  /** `origin + path prefix` with no trailing slash (e.g. `https://api.example.com`). */
  base: string
  /** Query parameters carried from the configured base URL (routing hints). */
  params: ReadonlyMap<string, string>
}

/**
 * Validate and normalize the raw configured value.
 *
 * Throws a descriptive `Error` when the value is missing or malformed —
 * the callers (module init, build startup) surface it as a hard failure.
 */
export function resolveApiBaseUrl(raw: string | undefined): ApiBaseUrl {
  const value = (raw ?? '').trim()
  if (value === '') {
    throw new Error(
      'VITE_API_BASE_URL is not configured. Set it to the backend origin, e.g. VITE_API_BASE_URL=http://localhost:3001',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`VITE_API_BASE_URL is not a valid URL: ${JSON.stringify(value)}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`VITE_API_BASE_URL must use http(s): ${JSON.stringify(value)}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('VITE_API_BASE_URL must not contain credentials')
  }
  if (parsed.hash) {
    throw new Error('VITE_API_BASE_URL must not contain a fragment')
  }
  // The base is `origin + path prefix`, never a trailing slash.
  const path = parsed.pathname.replace(/\/+$/, '')
  const base = `${parsed.origin}${path}`
  const params = new Map<string, string>()
  parsed.searchParams.forEach((v, k) => params.set(k, v))
  return Object.freeze({ base, params })
}

/**
 * Build the absolute URL for one backend API path.
 *
 * @param path API path beginning with `/` (e.g. `/api/sales`); may carry its
 *   own query string (e.g. `/api/sales?fy=…`) — it is merged with the
 *   per-request `search` and the configured base routing hints into ONE
 *   well-formed query (never a second `?`)
 * @param search optional per-request query parameters
 */
export function apiUrl(
  path: string,
  search?: URLSearchParams | string | Record<string, string>,
): string {
  if (!path.startsWith('/')) {
    throw new Error(`API paths must begin with "/": ${JSON.stringify(path)}`)
  }
  const request = new URLSearchParams()
  // A query embedded in the path is part of the per-request parameters —
  // without this, a path like `/api/sales?fy=…` plus base routing hints
  // would produce a malformed `…?fy=…?hint=…` URL.
  const queryStart = path.indexOf('?')
  let basePath = path
  if (queryStart >= 0) {
    new URLSearchParams(path.slice(queryStart + 1)).forEach((v, k) => request.append(k, v))
    basePath = path.slice(0, queryStart)
  }
  if (typeof search === 'string' || search instanceof URLSearchParams) {
    new URLSearchParams(search).forEach((v, k) => request.append(k, v))
  } else if (search) {
    for (const [k, v] of Object.entries(search)) request.append(k, String(v))
  }
  // Base routing hints always win: they are deployment infrastructure, not
  // application data.
  API_BASE.params.forEach((v, k) => request.set(k, v))
  const query = request.toString()
  return query ? `${API_BASE.base}${basePath}?${query}` : `${API_BASE.base}${basePath}`
}

/** The process-wide resolved API base (validated once at module load). */
export const API_BASE: ApiBaseUrl = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL)
