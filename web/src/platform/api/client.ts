// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE unified API client — the ONE browser→Go-server HTTP layer.
 *
 * Every call is credentialled cookie-session JSON against the configured
 * FUSION ONE Go API origin (`VITE_API_BASE_URL`, resolved once in
 * ./config): the opaque `fusion_session` HttpOnly cookie authenticates
 * (the browser attaches it automatically, including cross-origin via
 * `credentials: 'include'` + the server's CORS configuration), unsafe
 * methods pass the server's trusted-origin validation, and errors surface
 * the canonical envelope `{error: {code, message, requestId}}` as
 * `ApiError`.
 *
 * A 401 from any non-auth endpoint publishes `fusionone:session-expired`
 * so the session provider can re-resolve access state (and route to the
 * login page) — the cookie-session equivalent of the old token-refresh
 * failure path.
 */

import { apiUrl } from './config'

/** The canonical backend error. */
export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly requestId: string | null

  constructor(message: string, code: string, status: number, requestId: string | null) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.requestId = requestId
  }
}

/** The event fired when any non-auth endpoint answers 401. */
export const SESSION_EXPIRED_EVENT = 'fusionone:session-expired'

function publishSessionExpired(): void {
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT))
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; requestId?: string }
}

async function toApiError(res: Response): Promise<ApiError> {
  let code = 'API_ERROR'
  let message = `The server returned HTTP ${res.status}: ${res.statusText}`
  let requestId: string | null = res.headers.get('x-request-id')
  try {
    const body = (await res.json()) as ErrorEnvelope
    if (body.error) {
      if (body.error.code) code = body.error.code
      if (body.error.message) message = body.error.message
      if (body.error.requestId) requestId = body.error.requestId
    }
  } catch {
    // Not JSON — keep the HTTP fallback text.
  }
  return new ApiError(message, code, res.status, requestId)
}

export interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  /** Per-call timeout bound (ms). Defaults: 15s GET / 30s writes. */
  timeoutMs?: number
  /** Caller abort signal (e.g. TanStack Query's query cancellation): when
   * it fires the fetch aborts immediately, closing the connection so the
   * server stops the orphaned work (logged as a 499 client disconnect). */
  signal?: AbortSignal
  /** When true, a 401 response is an EXPECTED outcome of this call (the
   * session probe `/api/auth/session`, login, logout, password reset — calls
   * whose own 401 is a normal result, not a mid-session expiry signal). Such
   * a 401 does NOT publish `session-expired`, which would otherwise
   * self-invalidate the session query and create a recursive 401 loop.
   * Business endpoints leave this unset so a 401 during an established
   * session correctly signals expiry. This explicit per-call flag replaces
   * the prior URL-path heuristic. */
  allowUnauthenticated?: boolean
}

/** Combines the timeout bound with an optional caller signal (either one
 * aborting ends the request). Falls back to the timeout alone where
 * AbortSignal.any is unavailable. */
function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (!signal) return timeout
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeout, signal])
  return timeout
}

/**
 * Publish `session-expired` for a 401 that is NOT an expected unauthenticated
 * outcome. A 401 on a business endpoint during an established session means
 * the server revoked/expired the cookie mid-flight; a 401 on the session
 * probe or login (opted in via `allowUnauthenticated`) is a normal result
 * and must NOT publish — otherwise the session probe's own 401 would
 * self-invalidate the session query and recurse. 403 (permission denied)
 * NEVER publishes: the session is valid, the user is merely not permitted.
 */
function maybePublishSessionExpired(status: number, allowUnauthenticated: boolean): void {
  if (status === 401 && !allowUnauthenticated) publishSessionExpired()
}

/** One authenticated JSON request. Non-2xx throws ApiError. */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const timeoutMs = options.timeoutMs ?? (method === 'GET' ? 15_000 : 30_000)
  const res = await fetch(apiUrl(path), {
    method,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    cache: 'no-store',
    signal: requestSignal(timeoutMs, options.signal),
  })
  if (!res.ok) {
    // A dead session on any application endpoint is a global signal: the
    // session provider listens and re-resolves access state. Calls that
    // opt in to `allowUnauthenticated` (the session probe, login, logout)
    // do NOT publish — their 401 is an expected local outcome, not an
    // expiry signal.
    maybePublishSessionExpired(res.status, options.allowUnauthenticated ?? false)
    throw await toApiError(res)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export interface ApiUploadOptions {
  /** Extra form fields (e.g. the store-asset `kind`). */
  fields?: Record<string, string>
  timeoutMs?: number
}

/**
 * One authenticated multipart upload (single `file` part — the Go API's
 * upload contract). The browser derives the part's Content-Type from the
 * File, which the server validates.
 */
export async function apiUpload<T>(
  path: string,
  file: File,
  options: ApiUploadOptions = {},
): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  for (const [key, value] of Object.entries(options.fields ?? {})) {
    form.append(key, value)
  }
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json' },
    body: form,
    signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
  })
  if (!res.ok) {
    // Uploads are always business endpoints (party documents, store
    // assets, QR) — a 401 here is a mid-session expiry, never an expected
    // outcome. (No upload serves an auth endpoint, so no opt-in flag.)
    maybePublishSessionExpired(res.status, false)
    throw await toApiError(res)
  }
  return (await res.json()) as T
}

export interface DownloadedFile {
  blob: Blob
  /** Server-provided filename (Content-Disposition), null when absent. */
  filename: string | null
}

/** One authenticated binary download with the server's filename. */
export async function apiDownload(path: string, timeoutMs = 120_000): Promise<DownloadedFile> {
  const res = await fetch(apiUrl(path), {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    // Downloads are always business endpoints (party documents, reports)
    // — a 401 here is a mid-session expiry, never an expected outcome.
    maybePublishSessionExpired(res.status, false)
    throw await toApiError(res)
  }
  return { blob: await res.blob(), filename: filenameFromDisposition(res.headers.get('content-disposition')) }
}

export interface DownloadedDocument extends DownloadedFile {
  /** The server-issued canonical document version (X-Document-Version). */
  version: string | null
  /**
   * True when the server rendered this artifact while a CONFIGURED
   * branding asset was temporarily unavailable (X-Branding-Degraded). A
   * degraded artifact is NOT canonical: callers must not durable-cache
   * it under the version — the next acquisition re-fetches.
   */
  brandingDegraded: boolean
}

/**
 * One authenticated DOCUMENT download: like apiDownload, plus the canonical
 * document version header. Supports conditional revalidation — when
 * `ifNoneMatch` is provided and the server answers 304 Not Modified, the
 * result is `'not-modified'` and the caller reuses its cached artifact
 * (zero PDF bytes transferred). Authorization is unchanged: a 304 is only
 * ever issued for an authenticated, permitted request.
 */
export async function apiDownloadDocument(
  path: string,
  options: { ifNoneMatch?: string; timeoutMs?: number } = {},
): Promise<DownloadedDocument | 'not-modified'> {
  const headers: Record<string, string> = {}
  if (options.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch
  const res = await fetch(apiUrl(path), {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers,
    signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
  })
  if (res.status === 304) return 'not-modified'
  if (!res.ok) {
    // Document downloads are always business endpoints (invoices,
    // receipts, statements) — a 401 here is a mid-session expiry, never
    // an expected outcome.
    maybePublishSessionExpired(res.status, false)
    throw await toApiError(res)
  }
  return {
    blob: await res.blob(),
    filename: filenameFromDisposition(res.headers.get('content-disposition')),
    version: res.headers.get('x-document-version'),
    brandingDegraded: res.headers.get('x-branding-degraded') === 'true',
  }
}

/** Parses `attachment; filename="x.pdf"` / `filename*=UTF-8''x.pdf`. */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].trim())
    } catch {
      return utf8[1].trim()
    }
  }
  const quoted = /filename="([^"]+)"/i.exec(header)
  if (quoted) return quoted[1]
  const plain = /filename=([^;]+)/i.exec(header)
  if (plain) return plain[1].trim()
  return null
}
