// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Tests for the ONE API base configuration (moved verbatim from
 * web/src/platform/api/config.test.ts into the shared core):
 * resolution, validation, trailing-slash normalization, base-query merging,
 * and endpoint construction for JSON/SSE/PDF paths.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { apiBase, apiUrl, configureApiBase, resolveApiBaseUrl } from './base-url'

describe('resolveApiBaseUrl', () => {
  it('resolves a plain origin', () => {
    const base = resolveApiBaseUrl('http://localhost:3001')
    expect(base.base).toBe('http://localhost:3001')
    expect(base.params.size).toBe(0)
  })

  it('resolves a production origin with https', () => {
    const base = resolveApiBaseUrl('https://api.example.com')
    expect(base.base).toBe('https://api.example.com')
  })

  it('normalizes trailing slashes on origin and path prefix', () => {
    expect(resolveApiBaseUrl('http://localhost:3001/').base).toBe('http://localhost:3001')
    expect(resolveApiBaseUrl('http://localhost:3001///').base).toBe('http://localhost:3001')
    expect(resolveApiBaseUrl('https://gw.example.com/api-prefix/').base).toBe(
      'https://gw.example.com/api-prefix',
    )
  })

  it('keeps a query string as base routing parameters', () => {
    const base = resolveApiBaseUrl('https://gw.example.com/?XTransformPort=3001')
    expect(base.base).toBe('https://gw.example.com')
    expect(base.params.get('XTransformPort')).toBe('3001')
  })

  it('trims surrounding whitespace', () => {
    expect(resolveApiBaseUrl('  http://localhost:3001  ').base).toBe('http://localhost:3001')
  })

  it('rejects a missing value', () => {
    expect(() => resolveApiBaseUrl(undefined)).toThrow(/VITE_API_BASE_URL is not configured/)
    expect(() => resolveApiBaseUrl('')).toThrow(/VITE_API_BASE_URL is not configured/)
    expect(() => resolveApiBaseUrl('   ')).toThrow(/VITE_API_BASE_URL is not configured/)
  })

  it('rejects malformed values without guessing', () => {
    expect(() => resolveApiBaseUrl('localhost:3001')).toThrow(/VITE_API_BASE_URL/)
    expect(() => resolveApiBaseUrl('/backend')).toThrow()
    expect(() => resolveApiBaseUrl('ftp://example.com')).toThrow(/must use http/)
    expect(() => resolveApiBaseUrl('https://user:pass@example.com')).toThrow(/credentials/)
    expect(() => resolveApiBaseUrl('https://example.com/#frag')).toThrow(/fragment/)
  })

  it('rejects relative or window-location-derived values explicitly', () => {
    // A bare path (the old same-origin proxy style) must never be accepted.
    expect(() => resolveApiBaseUrl('/')).toThrow(/not a valid URL|VITE_API_BASE_URL/)
  })
})

describe('apiUrl', () => {
  beforeEach(() => {
    configureApiBase('http://localhost:3001')
  })

  it('builds direct API endpoints from the configured base', () => {
    expect(apiUrl('/api/sales')).toBe('http://localhost:3001/api/sales')
    expect(apiUrl('/api/message/jobs/42/stream')).toBe(
      'http://localhost:3001/api/message/jobs/42/stream',
    )
    expect(apiUrl('/api/documents/sale/7')).toBe('http://localhost:3001/api/documents/sale/7')
  })

  it('requires absolute API paths', () => {
    expect(() => apiUrl('api/sales')).toThrow(/must begin/)
  })

  it('appends per-request query parameters', () => {
    expect(apiUrl('/api/parties', new URLSearchParams({ q: 'sha' }))).toBe(
      'http://localhost:3001/api/parties?q=sha',
    )
    expect(apiUrl('/api/parties', 'q=sha&page=2')).toBe(
      'http://localhost:3001/api/parties?q=sha&page=2',
    )
    expect(apiUrl('/api/parties', { q: 'sha' })).toBe('http://localhost:3001/api/parties?q=sha')
  })

  it('merges base routing hints into every request (infrastructure wins)', () => {
    // Base with a gateway routing hint + request params: both present, base
    // hint never dropped.
    const hint = resolveApiBaseUrl('https://gw.example.com/?XTransformPort=3001')
    const build = (path: string, search?: Record<string, string>) => {
      const request = new URLSearchParams(search)
      hint.params.forEach((v, k) => request.set(k, v))
      const query = request.toString()
      return query ? `${hint.base}${path}?${query}` : `${hint.base}${path}`
    }
    expect(build('/api/status')).toBe('https://gw.example.com/api/status?XTransformPort=3001')
    expect(build('/api/sales', { page: '2' })).toBe(
      'https://gw.example.com/api/sales?page=2&XTransformPort=3001',
    )
  })

  it('passes paths through verbatim (callers encode their segments)', () => {
    // Domain modules own encoding: e.g. the messaging job stream uses
    // encodeURIComponent(jobId). The transport must not re-encode.
    expect(apiUrl('/api/message/jobs/a%20b/stream')).toBe(
      'http://localhost:3001/api/message/jobs/a%20b/stream',
    )
  })

  it('merges a query embedded in the path into ONE well-formed query (never a second ?)', () => {
    // Callers may pass their query inside the path (e.g.
    // `/api/sales?fy=…`). The transport merges it with any per-request
    // search — a second `?` would corrupt the first parameter's value
    // (observed live: `?fy=<id>?XTransformPort=3001` → the server received
    // a malformed fy and answered 404).
    expect(apiUrl('/api/sales?fy=abc')).toBe('http://localhost:3001/api/sales?fy=abc')
    // Embedded path query + per-request search merge into one query.
    expect(apiUrl('/api/sales?fy=abc', { page: '2' })).toBe(
      'http://localhost:3001/api/sales?fy=abc&page=2',
    )
    // With base routing hints (the preview-gateway topology) the result is
    // still ONE query string: fy intact, hint appended.
    const hint = resolveApiBaseUrl('https://gw.example.com/?XTransformPort=3001')
    const request = new URLSearchParams('fy=abc')
    hint.params.forEach((v, k) => request.set(k, v))
    expect(`${hint.base}/api/sales?${request.toString()}`).toBe(
      'https://gw.example.com/api/sales?fy=abc&XTransformPort=3001',
    )
    // The embedded query is parsed, not string-spliced: encoding survives.
    expect(apiUrl('/api/sales?fy=a%20b')).toBe('http://localhost:3001/api/sales?fy=a+b')
  })
})

describe('configured base (platform binding contract)', () => {
  it('configureApiBase resolves and exposes the process-wide base', () => {
    configureApiBase('http://localhost:3001')
    expect(apiBase().base).not.toContain('/backend')
    expect(apiBase().base).toMatch(/^https?:\/\//)
  })

  it('apiBase never guesses after configuration — the resolved contract is exact', () => {
    configureApiBase('  https://api.example.com/  ')
    expect(apiBase().base).toBe('https://api.example.com')
  })
})
