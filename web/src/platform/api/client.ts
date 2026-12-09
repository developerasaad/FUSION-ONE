// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE unified API client — the ONE web→Go-server HTTP layer
 * (transport ADAPTER over the shared core contract).
 *
 * Every call is credentialled cookie-session JSON against the configured
 * FUSION ONE Go API origin: the opaque `fusion_session` HttpOnly cookie
 * authenticates (the browser attaches it automatically, including
 * cross-origin via `credentials: 'include'` + the server's CORS
 * configuration), unsafe methods pass the server's trusted-origin
 * validation, and errors surface the canonical envelope
 * `{error: {code, message, requestId}}` as `ApiError`.
 *
 * Unified application milestone 2: the canonical error classification, the
 * 401 session-expiry policy, the per-method timeout defaults and the
 * Content-Disposition filename parser live in @fusion-one/core
 * (api/http.ts) and are shared by every application target. THIS module
 * is the web platform's execution adapter: fetch with cookie credentials,
 * FormData/Blob mechanics, and the window-event binding of the
 * session-expiry notification.
 */

import { apiUrl } from './config'
import type { ApiFetchOptions } from '@fusion-one/core'
import {
  ApiError,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  SESSION_EXPIRED_EVENT,
  defaultFetchTimeoutMs,
  filenameFromDisposition,
  parseApiError,
  shouldPublishSessionExpired,
} from '@fusion-one/core'

// The canonical contracts are shared: re-export them so every existing
// consumer import keeps working unchanged.
export { ApiError, SESSION_EXPIRED_EVENT, filenameFromDisposition } from '@fusion-one/core'
export type { ApiFetchOptions } from '@fusion-one/core'
export type { ApiErrorResponseInput } from '@fusion-one/core'

function publishSessionExpired(): void {
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT))
}

/**
 * The web adapter's error mapping: extract the HTTP coordinates and the
 * parsed body from the fetch Response, then classify canonically.
 */
async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Not JSON — the canonical classifier keeps the HTTP fallback text.
  }
  return parseApiError({
    status: res.status,
    statusText: res.statusText,
    requestId: res.headers.get('x-request-id'),
    body,
  })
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
 * Publish `session-expired` for a 401 that is NOT an expected
 * unauthenticated outcome — the canonical 401 policy decides, this
 * adapter only binds the notification to the window event.
 */
function maybePublishSessionExpired(status: number, allowUnauthenticated: boolean): void {
  if (shouldPublishSessionExpired(status, allowUnauthenticated)) publishSessionExpired()
}

/** One authenticated JSON request. Non-2xx throws ApiError. */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const timeoutMs = options.timeoutMs ?? defaultFetchTimeoutMs(method)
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
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS),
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
export async function apiDownload(
  path: string,
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
): Promise<DownloadedFile> {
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
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS),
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
