// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Tests for the central HTTP client's session-expiry signaling and credential
 * behavior (mandate §26 frontend: "API client always uses credentials: include";
 * "session 401 does not publish recursive session-expired"; "403 does not
 * invalidate session").
 *
 * The ONE rule under test: a 401 on a business endpoint during an established
 * session publishes `session-expired` (so the SessionProvider re-resolves);
 * a 401 on an auth endpoint opted in via `allowUnauthenticated` (the session
 * probe, login, logout) does NOT — otherwise the session probe's own 401 would
 * self-invalidate the session query and recurse. A 403 (permission denied)
 * NEVER publishes: the session is valid, the user is merely not permitted.
 * Every request carries `credentials: 'include'` so the opaque HttpOnly cookie
 * rides cross-origin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock the config module so apiUrl returns a predictable URL without needing
// the real VITE_API_BASE_URL at module load.
vi.mock('./config', () => ({
  apiUrl: (path: string) => `http://localhost:3001${path}`,
  resolveApiBaseUrl: (raw: string) => ({ base: raw, params: new Map() }),
}))

// Import AFTER the mock is registered.
const { apiFetch, apiUpload, apiDownload, SESSION_EXPIRED_EVENT } = await import('./client')

/** Captures every dispatched window event. */
let dispatched: CustomEvent[]
let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  dispatched = []
  vi.stubGlobal(
    'dispatchEvent',
    vi.fn((e: Event) => {
      dispatched.push(e as CustomEvent)
    }),
  )
  originalFetch = globalThis.fetch
})

afterEach(() => {
  vi.unstubAllGlobals()
  globalThis.fetch = originalFetch
})

/** A fetch stub that returns the given status + a JSON error envelope. */
function stubFetch(status: number, body: unknown = { error: { code: 'X', message: 'm' } }): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', 'x-request-id': 'req_test' },
      }),
    ),
  )
}

/** Counts how many dispatched events were the session-expired event. */
function sessionExpiredCount(): number {
  return dispatched.filter((e) => e.type === SESSION_EXPIRED_EVENT).length
}

/** Extracts the credentials mode from the last fetch call's init. */
function lastFetchCredentials(): string | undefined {
  const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
  const init = calls[calls.length - 1]?.[1] as RequestInit | undefined
  return init?.credentials
}

describe('apiFetch — credentials', () => {
  it('always sends credentials: include (the opaque HttpOnly cookie)', async () => {
    stubFetch(200, { ok: true })
    await apiFetch('/api/store')
    expect(lastFetchCredentials()).toBe('include')
  })

  it('sends credentials: include on POST writes too', async () => {
    stubFetch(200, { ok: true })
    await apiFetch('/api/sales', { method: 'POST', body: {} })
    expect(lastFetchCredentials()).toBe('include')
  })
})

describe('apiFetch — session-expired signaling', () => {
  it('publishes session-expired for a 401 on a business endpoint', async () => {
    stubFetch(401)
    await expect(apiFetch('/api/store')).rejects.toThrow()
    expect(sessionExpiredCount()).toBe(1)
  })

  it('does NOT publish session-expired when allowUnauthenticated is set (the session probe)', async () => {
    stubFetch(401)
    await expect(
      apiFetch('/api/auth/session', { allowUnauthenticated: true }),
    ).rejects.toThrow()
    expect(sessionExpiredCount()).toBe(0)
  })

  it('does NOT publish session-expired for a 403 (permission denied, not session)', async () => {
    stubFetch(403)
    await expect(apiFetch('/api/store')).rejects.toThrow()
    expect(sessionExpiredCount()).toBe(0)
  })

  it('does NOT publish session-expired for a 200', async () => {
    stubFetch(200, { ok: true })
    await apiFetch('/api/store')
    expect(sessionExpiredCount()).toBe(0)
  })

  it('does NOT publish for a 500 (transient — not an auth signal)', async () => {
    stubFetch(500)
    await expect(apiFetch('/api/store')).rejects.toThrow()
    expect(sessionExpiredCount()).toBe(0)
  })
})

describe('apiUpload — credentials + 401 signaling', () => {
  it('sends credentials: include', async () => {
    stubFetch(200, { url: 'x' })
    await apiUpload('/api/store/assets', new File(['x'], 'f.png'))
    expect(lastFetchCredentials()).toBe('include')
  })

  it('publishes session-expired on 401 (uploads are always business endpoints)', async () => {
    stubFetch(401)
    await expect(
      apiUpload('/api/store/assets', new File(['x'], 'f.png')),
    ).rejects.toThrow()
    expect(sessionExpiredCount()).toBe(1)
  })
})

describe('apiDownload — credentials + 401 signaling', () => {
  it('sends credentials: include', async () => {
    stubFetch(200, new Blob(['x']))
    await apiDownload('/api/documents/x')
    expect(lastFetchCredentials()).toBe('include')
  })

  it('publishes session-expired on 401 (downloads are always business endpoints)', async () => {
    stubFetch(401)
    await expect(apiDownload('/api/documents/x')).rejects.toThrow()
    expect(sessionExpiredCount()).toBe(1)
  })
})
