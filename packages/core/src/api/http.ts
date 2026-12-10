// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE shared core — the canonical HTTP request/error contract.
 *
 * The backend's error model is the canonical envelope
 * `{error: {code, message, requestId}}`; the 401 session-expiry policy,
 * the per-method timeout defaults and the download filename contract are
 * product behavior shared by every application target. Platform adapters
 * (web fetch with cookie credentials; the Expo target's transport) own
 * only the EXECUTION: issuing the request, attaching credentials, reading
 * their platform's response object, and binding the session-expiry
 * notification to their platform's event mechanism. They delegate every
 * classification decision to this module.
 */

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

/**
 * The event name for the session-expiry notification. Each platform binds
 * it to its own mechanism (web: a window CustomEvent dispatched by the
 * transport adapter; native: the app shell's event seam) — the NAME and
 * the policy below are the shared contract.
 */
export const SESSION_EXPIRED_EVENT = 'fusionone:session-expired'

/**
 * 401 session-expiry policy: a 401 from any non-auth endpoint is a global
 * mid-session expiry signal (the server revoked or expired the cookie
 * mid-flight); calls that opt in via `allowUnauthenticated` (the session
 * probe, login, logout, password reset — calls whose own 401 is a normal
 * result) do NOT publish, otherwise the session probe's own 401 would
 * self-invalidate the session query and recurse. 403 (permission denied)
 * NEVER publishes: the session is valid, the user is merely not permitted.
 */
export function shouldPublishSessionExpired(
  status: number,
  allowUnauthenticated: boolean,
): boolean {
  return status === 401 && !allowUnauthenticated
}

/**
 * What a transport adapter extracts from its platform's response for
 * error classification: the HTTP coordinates and the already-parsed JSON
 * body (which may or may not be the canonical envelope).
 */
export interface ApiErrorResponseInput {
  status: number
  statusText?: string
  /** Request id from the x-request-id response header, when readable. */
  requestId: string | null
  /** The parsed JSON body (unknown shape; non-envelope bodies keep the HTTP fallback text). */
  body: unknown
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; requestId?: string }
}

/**
 * Classify one failed response into the canonical ApiError: the envelope's
 * code/message/requestId when present, the honest HTTP fallback text
 * otherwise (never a fabricated message).
 */
export function parseApiError(input: ApiErrorResponseInput): ApiError {
  let code = 'API_ERROR'
  let message = `The server returned HTTP ${input.status}: ${input.statusText ?? ''}`
  let requestId = input.requestId
  const body = input.body as ErrorEnvelope | null
  if (body?.error) {
    if (body.error.code) code = body.error.code
    if (body.error.message) message = body.error.message
    if (body.error.requestId) requestId = body.error.requestId
  }
  return new ApiError(message, code, input.status, requestId)
}

/**
 * The safe diagnostic line for a failed request: the ONLY fields
 * deliberately safe for user-visible support correlation — the HTTP
 * status, the stable machine error code, and the server's request id
 * (designed to be shared; the backend exposes it to clients and includes
 * it in every error envelope and its own logs). NEVER anything about the
 * request itself: no passwords, no OTPs, no cookies or session
 * credentials, no authorization tokens, no request bodies, no URLs with
 * query parameters, no user identifiers.
 *
 * Returns null when the failure is not a classified ApiError (a network
 * throw, a programming error) — no diagnostics are invented. Each
 * application target decides where (and whether) to surface the line;
 * passing it alongside an operation label is the supported pattern
 * (e.g. `Sign in failed · HTTP 403 · CSRF_ORIGIN_REJECTED · req_...`).
 */
export function apiErrorDiagnostics(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null
  const parts: string[] = [`HTTP ${err.status}`, err.code]
  if (err.requestId) parts.push(err.requestId)
  return parts.join(' · ')
}

/**
 * Per-call request options for one authenticated API operation. The
 * timeout bound combines with the caller's abort signal at the transport
 * layer; the DEFAULTS below are the product contract.
 */
export interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  /** Per-call timeout bound (ms). Defaults: 15s GET / 30s writes. */
  timeoutMs?: number
  /**
   * Caller abort signal (e.g. TanStack Query's query cancellation): when
   * it fires the transport aborts immediately, closing the connection so
   * the server stops the orphaned work (logged as a 499 client
   * disconnect).
   */
  signal?: AbortSignal
  /**
   * When true, a 401 response is an EXPECTED outcome of this call (see
   * shouldPublishSessionExpired).
   */
  allowUnauthenticated?: boolean
}

/** The per-method timeout defaults (product contract). */
export const DEFAULT_GET_TIMEOUT_MS = 15_000
export const DEFAULT_WRITE_TIMEOUT_MS = 30_000
/** Uploads (multipart) default: 60s. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000
/** Binary downloads (documents, reports) default: 120s. */
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000

export function defaultFetchTimeoutMs(method: string): number {
  return method === 'GET' ? DEFAULT_GET_TIMEOUT_MS : DEFAULT_WRITE_TIMEOUT_MS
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
