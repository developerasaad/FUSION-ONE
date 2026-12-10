// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE unified API client — the ONE mobile→Go-server HTTP layer
 * (transport ADAPTER over the shared core contract).
 *
 * AUTHENTICATION TRANSPORT (unified-application §32 resolution): the app
 * uses the SAME opaque server-managed `fusion_session` cookie the browser
 * uses — React Native's fetch executes through the platform networking
 * stack, which persists and re-attaches cookies to the same origin
 * automatically (Android CookieManager; the Expo web verification target
 * attaches them via `credentials: 'include'` exactly like the web app).
 * `credentials: 'include'` is passed unconditionally so the identical call
 * site is correct on every runtime. This preserves the existing security
 * contract unchanged: server-side session validation/expiry/revocation,
 * the Origin/CSRF checks on unsafe methods, and NO credentials exposed to
 * application JavaScript (the cookie is HttpOnly and never readable here).
 *
 * Unified application milestone 3: the canonical error classification, the
 * 401 session-expiry policy, the per-method timeout defaults and the
 * Content-Disposition filename parser live in @fusion-one/core (api/http.ts)
 * and are shared with the web target. THIS module is the mobile platform's
 * execution adapter: fetch with cookie credentials, the timeout-signal
 * fallback for runtimes without AbortSignal.timeout, and the event-emitter
 * binding of the session-expiry notification (no window events on native).
 */

import { Platform } from 'react-native'

import { API_BASE, apiUrl } from './config'
import { publishEvent } from '../events'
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

// The canonical contracts are shared: re-export them so every consumer
// imports the ONE declaration set from its platform client.
export { ApiError, SESSION_EXPIRED_EVENT, filenameFromDisposition } from '@fusion-one/core'
export type { ApiFetchOptions, ApiErrorResponseInput } from '@fusion-one/core'

/** The login-handover notification (mirrors the web's session-established
 *  event name so the vocabulary is identical across targets). */
export const SESSION_ESTABLISHED_EVENT = 'fusionone:session-established'

function publishSessionExpired(): void {
  publishEvent(SESSION_EXPIRED_EVENT)
}

/**
 * THE NATIVE CLIENT'S DECLARED ORIGIN (the CSRF seam the independent
 * security review's C-1 correction):
 *
 * React Native's fetch is NOT a browser — on Android/iOS it sends
 * neither `Origin` nor `Referer`, and the server's fail-closed
 * unsafe-method Origin check would reject EVERY mutating request
 * (403 CSRF_ORIGIN_REJECTED — live-verified against the production
 * backend) before authentication even runs. A native application is
 * not a browser-mediated requester (CSRF is a browser attack class;
 * the check exists to stop hostile SITES driving the user's browser),
 * so the native transport DECLARES its origin explicitly on every
 * unsafe method: the API's own origin, derived from the ONE resolved
 * API base — never a second, drifting configuration source. The
 * SERVER stays authoritative: this declared origin is only ever
 * accepted when the operator registers it in FUSIONONE_ALLOWED_ORIGINS
 * (the deployment requirement recorded with this change) — an
 * undeclared/unknown origin is rejected exactly as before, and the
 * browser targets are untouched (their Origin is browser-enforced
 * and cannot be scripted — this header is native-only, never set on
 * the web target).
 */
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const NATIVE_REQUEST_ORIGIN = (() => {
  if (!API_BASE) return null
  try {
    return new URL(API_BASE.base).origin
  } catch {
    return null
  }
})()

/** The native-only Origin declaration for unsafe methods (empty on web). */
function nativeOriginHeaders(method: string): Record<string, string> {
  if (Platform.OS === 'web') return {}
  if (!UNSAFE_METHODS.has(method.toUpperCase())) return {}
  if (!NATIVE_REQUEST_ORIGIN) return {}
  return { Origin: NATIVE_REQUEST_ORIGIN }
}

/**
 * The mobile adapter's error mapping: extract the HTTP coordinates and the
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
    requestId: res.headers?.get?.('x-request-id') ?? null,
    body,
  })
}

/**
 * Timeout bound that works on runtimes without AbortSignal.timeout: a
 * manual AbortController with a timer, aborting the request at the bound.
 */
function timeoutSignal(timeoutMs: number): { signal: AbortSignal; cancel: () => void } {
  if (typeof (AbortSignal as { timeout?: unknown }).timeout === 'function') {
    return { signal: AbortSignal.timeout(timeoutMs), cancel: () => {} }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return { signal: controller.signal, cancel: () => clearTimeout(timer) }
}

/**
 * Combine the timeout bound with an optional caller signal: whichever
 * aborts first ends the request. Uses AbortSignal.any where available;
 * otherwise a single AbortController driven by both the timer and the
 * caller's signal.
 */
function requestSignal(
  timeoutMs: number,
  signal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onCallerAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onCallerAbort, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onCallerAbort)
    },
  }
}

/**
 * Publish `session-expired` for a 401 that is NOT an expected
 * unauthenticated outcome — the canonical 401 policy decides, this
 * adapter only binds the notification to the platform event emitter.
 */
function maybePublishSessionExpired(status: number, allowUnauthenticated: boolean): void {
  if (shouldPublishSessionExpired(status, allowUnauthenticated)) publishSessionExpired()
}

/** One authenticated JSON request. Non-2xx throws ApiError. */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const timeoutMs = options.timeoutMs ?? defaultFetchTimeoutMs(method)
  const bound = requestSignal(timeoutMs, options.signal)
  let res: Response
  try {
    res = await fetch(apiUrl(path), {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...nativeOriginHeaders(method),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: bound.signal,
    })
  } finally {
    bound.cleanup()
  }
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

/** A native file part for uploads: the RN FormData file descriptor shape
 *  (uri/name/type) on native; a File/Blob on the Expo web target. */
export type NativeFilePart = { uri: string; name: string; type: string } | File | Blob

export interface ApiUploadOptions {
  /** Extra form fields (e.g. the store-asset `kind`). */
  fields?: Record<string, string>
  timeoutMs?: number
}

/**
 * One authenticated multipart upload (single `file` part — the Go API's
 * upload contract). The part carries the platform's file descriptor.
 */
export async function apiUpload<T>(
  path: string,
  file: NativeFilePart,
  options: ApiUploadOptions = {},
): Promise<T> {
  const form = new FormData()
  // At RUNTIME React Native's FormData accepts the native {uri,name,type}
  // file descriptor (and the browser FormData accepts File/Blob on the Expo
  // web target); the cast bridges the DOM-lib static type to the RN runtime.
  form.append('file', file as unknown as Blob)
  for (const [key, value] of Object.entries(options.fields ?? {})) {
    form.append(key, value)
  }
  const bound = timeoutSignal(options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(apiUrl(path), {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json', ...nativeOriginHeaders('POST') },
      body: form,
      signal: bound.signal,
    })
  } finally {
    bound.cancel()
  }
  if (!res.ok) {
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

export interface DownloadedDocument extends DownloadedFile {
  /** The server-issued canonical document version (X-Document-Version). */
  version: string | null
  /**
   * True when the server rendered this artifact while a CONFIGURED
   * branding asset was temporarily unavailable (X-Branding-Degraded). A
   * degraded artifact is NOT canonical: callers must not durable-cache
   * it under the version — the next acquisition re-fetches (the shared
   * core contract, mandate §68–§72).
   */
  brandingDegraded: boolean
}

/**
 * One authenticated DOCUMENT download: like apiDownload, plus the canonical
 * document version header. Supports conditional revalidation — when
 * `ifNoneMatch` is provided and the server answers 304 Not Modified, the
 * result is `'not-modified'` and the caller reuses its cached artifact
 * (zero PDF bytes transferred). Authorization is unchanged: a 304 is only
 * ever issued for an authenticated, permitted request. (The mobile mirror
 * of the web transport's apiDownloadDocument — the documents pipeline
 * milestone 5.)
 */
export async function apiDownloadDocument(
  path: string,
  options: { ifNoneMatch?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<DownloadedDocument | 'not-modified'> {
  const headers: Record<string, string> = {}
  if (options.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch
  const bound = requestSignal(options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS, options.signal)
  let res: Response
  try {
    res = await fetch(apiUrl(path), {
      method: 'GET',
      credentials: 'include',
      headers,
      signal: bound.signal,
    })
  } finally {
    bound.cleanup()
  }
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
    filename: filenameFromDisposition(res.headers?.get?.('content-disposition') ?? null),
    version: res.headers?.get?.('x-document-version') ?? null,
    brandingDegraded: res.headers?.get?.('x-branding-degraded') === 'true',
  }
}

/** One authenticated binary download with the server's filename. */
export async function apiDownload(
  path: string,
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
): Promise<DownloadedFile> {
  const bound = timeoutSignal(timeoutMs)
  let res: Response
  try {
    res = await fetch(apiUrl(path), {
      method: 'GET',
      credentials: 'include',
      signal: bound.signal,
    })
  } finally {
    bound.cancel()
  }
  if (!res.ok) {
    maybePublishSessionExpired(res.status, false)
    throw await toApiError(res)
  }
  return {
    blob: await res.blob(),
    filename: filenameFromDisposition(res.headers?.get?.('content-disposition') ?? null),
  }
}

/**
 * Publish the login handover: the login screen calls this after a
 * successful POST /api/auth/login so routing resolves without waiting for
 * the session refetch. The platform emitter carries the typed principal.
 */
export function publishSessionEstablished(principal: {
  id: string
  email: string
  displayName: string | null
  role: string
}): void {
  publishEvent(SESSION_ESTABLISHED_EVENT, principal)
}
