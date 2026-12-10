// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Canonical HTTP request/error contract tests: error-envelope
 * classification, the 401 session-expiry policy, the timeout defaults and
 * the Content-Disposition filename parser.
 */
import { describe, expect, it } from 'vitest'
import {
  ApiError,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  DEFAULT_GET_TIMEOUT_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  DEFAULT_WRITE_TIMEOUT_MS,
  SESSION_EXPIRED_EVENT,
  apiErrorDiagnostics,
  defaultFetchTimeoutMs,
  filenameFromDisposition,
  parseApiError,
  shouldPublishSessionExpired,
} from './http'

describe('parseApiError — canonical envelope classification', () => {
  it('uses the envelope code/message/requestId when present', () => {
    const err = parseApiError({
      status: 409,
      statusText: 'Conflict',
      requestId: 'req-1',
      body: { error: { code: 'STOCK_NOT_AVAILABLE', message: 'Device is sold.', requestId: 'req-2' } },
    })
    expect(err).toBeInstanceOf(ApiError)
    expect(err.name).toBe('ApiError')
    expect(err.code).toBe('STOCK_NOT_AVAILABLE')
    expect(err.message).toBe('Device is sold.')
    expect(err.status).toBe(409)
    expect(err.requestId).toBe('req-2') // the envelope's id wins
  })

  it('keeps the header request id when the envelope has none', () => {
    const err = parseApiError({
      status: 500,
      statusText: 'Internal Server Error',
      requestId: 'req-3',
      body: { error: { code: 'INTERNAL' } },
    })
    expect(err.code).toBe('INTERNAL')
    expect(err.requestId).toBe('req-3')
  })

  it('falls back to the honest HTTP text for non-envelope bodies', () => {
    const err = parseApiError({ status: 502, statusText: 'Bad Gateway', requestId: null, body: null })
    expect(err.code).toBe('API_ERROR')
    expect(err.message).toBe('The server returned HTTP 502: Bad Gateway')
    expect(err.requestId).toBeNull()
  })

  it('keeps a partial envelope honest (missing message keeps the HTTP text)', () => {
    const err = parseApiError({
      status: 400,
      statusText: 'Bad Request',
      requestId: null,
      body: { error: { code: 'VALIDATION' } },
    })
    expect(err.code).toBe('VALIDATION')
    expect(err.message).toBe('The server returned HTTP 400: Bad Request')
  })
})

describe('shouldPublishSessionExpired — the 401 policy', () => {
  it('publishes a mid-session 401 on business endpoints', () => {
    expect(shouldPublishSessionExpired(401, false)).toBe(true)
  })

  it('does not publish for opted-in calls (their 401 is an expected outcome)', () => {
    expect(shouldPublishSessionExpired(401, true)).toBe(false)
  })

  it('never publishes for other statuses (403 = permission, not session)', () => {
    expect(shouldPublishSessionExpired(403, false)).toBe(false)
    expect(shouldPublishSessionExpired(500, false)).toBe(false)
    expect(shouldPublishSessionExpired(200, false)).toBe(false)
  })

  it('the event name is the product contract constant', () => {
    expect(SESSION_EXPIRED_EVENT).toBe('fusionone:session-expired')
  })
})

describe('timeout defaults', () => {
  it('GET defaults to 15s, writes to 30s', () => {
    expect(defaultFetchTimeoutMs('GET')).toBe(DEFAULT_GET_TIMEOUT_MS)
    expect(defaultFetchTimeoutMs('GET')).toBe(15_000)
    expect(defaultFetchTimeoutMs('POST')).toBe(DEFAULT_WRITE_TIMEOUT_MS)
    expect(defaultFetchTimeoutMs('POST')).toBe(30_000)
    expect(defaultFetchTimeoutMs('PUT')).toBe(DEFAULT_WRITE_TIMEOUT_MS)
    expect(defaultFetchTimeoutMs('DELETE')).toBe(DEFAULT_WRITE_TIMEOUT_MS)
  })

  it('uploads and downloads carry their own product defaults', () => {
    expect(DEFAULT_UPLOAD_TIMEOUT_MS).toBe(60_000)
    expect(DEFAULT_DOWNLOAD_TIMEOUT_MS).toBe(120_000)
  })
})

describe('filenameFromDisposition — Content-Disposition contract', () => {
  it('parses the quoted form', () => {
    expect(filenameFromDisposition('attachment; filename="invoice-12.pdf"')).toBe('invoice-12.pdf')
  })

  it('parses the UTF-8 extended form (decoded)', () => {
    expect(filenameFromDisposition("attachment; filename*=UTF-8''bill%20r%C3%A9ceipt.pdf")).toBe(
      'bill réceipt.pdf',
    )
  })

  it('falls back to the raw value when the UTF-8 form does not decode', () => {
    expect(filenameFromDisposition("attachment; filename*=UTF-8''%zz.pdf")).toBe('%zz.pdf')
  })

  it('parses the bare filename= form and trims it', () => {
    expect(filenameFromDisposition('attachment; filename=plain.pdf ')).toBe('plain.pdf')
  })

  it('returns null for absent or unrecognized headers', () => {
    expect(filenameFromDisposition(null)).toBeNull()
    expect(filenameFromDisposition('inline')).toBeNull()
    expect(filenameFromDisposition('attachment; size=12')).toBeNull()
  })
})

describe('apiErrorDiagnostics — the safe diagnostic line', () => {
  it('formats exactly the safe fields: status, code, requestId', () => {
    const err = parseApiError({
      status: 403,
      statusText: 'Forbidden',
      requestId: null,
      body: {
        error: {
          code: 'CSRF_ORIGIN_REJECTED',
          message: 'Request blocked: the request did not originate from the application.',
          requestId: 'req_7628dc122d3a9515',
        },
      },
    })
    expect(apiErrorDiagnostics(err)).toBe('HTTP 403 · CSRF_ORIGIN_REJECTED · req_7628dc122d3a9515')
  })

  it('omits the requestId segment when the server did not provide one', () => {
    const err = new ApiError('The server returned HTTP 502', 'API_ERROR', 502, null)
    expect(apiErrorDiagnostics(err)).toBe('HTTP 502 · API_ERROR')
  })

  it('returns null for non-ApiError failures — diagnostics are never invented', () => {
    expect(apiErrorDiagnostics(new Error('network request failed'))).toBeNull()
    expect(apiErrorDiagnostics('HTTP 500')).toBeNull()
    expect(apiErrorDiagnostics(undefined)).toBeNull()
  })

  it('never carries request material: the line is built only from classified safe fields', () => {
    const err = parseApiError({
      status: 401,
      statusText: 'Unauthorized',
      requestId: 'req-9',
      body: { error: { code: 'API_AUTH_REQUIRED', message: 'Sign in to continue.' } },
    })
    const line = apiErrorDiagnostics(err) ?? ''
    expect(line).not.toContain('password')
    expect(line).not.toContain('cookie')
    expect(line).not.toContain('Authorization')
    expect(line).toContain('HTTP 401')
    expect(line).toContain('API_AUTH_REQUIRED')
    expect(line).toContain('req-9')
  })
})
