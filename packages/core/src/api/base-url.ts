// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE shared core — the ONE API base configuration (canonical).
 *
 * The resolution, validation, trailing-slash normalization and query-merge
 * semantics of the application's API base URL are product contracts shared
 * by every application target. Domain modules know only paths
 * (`/api/sales`, `/api/documents/...`) — they never see the base URL, the
 * origin, the proxy, or any platform's location object. There is
 * deliberately NO fallback to window.location: a missing or malformed
 * value fails loudly instead of silently guessing the backend.
 *
 * The configured base URL may carry a query string (e.g.
 * `https://gateway.example/?XTransformPort=3001`): infrastructure routing
 * hints from the deployment's reverse proxy travel with every request —
 * merged centrally here, never sprinkled through domain modules.
 *
 * Platform note: the raw value historically arrives from the web build
 * environment (VITE_API_BASE_URL); the error texts keep that name because
 * it is the product's documented configuration contract. Each application
 * target passes its configured raw value to configureApiBase(...) exactly
 * once at startup — the core itself never reads any environment.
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
 * the caller surfaces it as a hard startup failure.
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
 * Build the absolute URL for one backend API path against a RESOLVED base.
 *
 * @param base the resolved API base (see resolveApiBaseUrl)
 * @param path API path beginning with `/` (e.g. `/api/sales`); may carry its
 *   own query string (e.g. `/api/sales?fy=…`) — it is merged with the
 *   per-request `search` and the base routing hints into ONE well-formed
 *   query (never a second `?`)
 * @param search optional per-request query parameters
 */
export function buildApiUrl(
  base: ApiBaseUrl,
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
  base.params.forEach((v, k) => request.set(k, v))
  const query = request.toString()
  return query ? `${base.base}${basePath}?${query}` : `${base.base}${basePath}`
}

/**
 * The process-wide configured API base. Each application target configures
 * exactly once at startup with its own platform's configured raw value
 * (web: `import.meta.env.VITE_API_BASE_URL`); the resolved result is
 * returned for convenience (callers may also keep the reference).
 */
let CONFIGURED: ApiBaseUrl | null = null

export function configureApiBase(raw: string | undefined): ApiBaseUrl {
  CONFIGURED = resolveApiBaseUrl(raw)
  return CONFIGURED
}

/** The configured base; throws before configureApiBase has run. */
export function apiBase(): ApiBaseUrl {
  if (!CONFIGURED) {
    throw new Error(
      'The API base is not configured — call configureApiBase(...) once at application startup with the configured backend origin.',
    )
  }
  return CONFIGURED
}

/**
 * Build the absolute URL for one backend API path against the CONFIGURED
 * base. Signature and semantics are identical to the web platform's
 * historical `apiUrl` so existing consumers migrate without churn.
 */
export function apiUrl(
  path: string,
  search?: URLSearchParams | string | Record<string, string>,
): string {
  return buildApiUrl(apiBase(), path, search)
}
