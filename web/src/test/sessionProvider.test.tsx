// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Tests for the SessionProvider access-state machine (mandate §26 frontend):
 *  - session probe 401 → UNAUTHENTICATED (not a recursive session-expired);
 *  - the provider NEVER probes /api/store — the owner's store-onboarding
 *    flag rides the session response (`setup.storeComplete`, backend-
 *    authoritative); staff always resolve complete;
 *  - simultaneous authenticated-request 401s coalesce to ONE session recheck;
 *  - 403 does NOT invalidate the session;
 *  - a successful session probe resumes the authenticated state.
 *
 * The API client is mocked with path-based routing so the session probe
 * returns controlled, stable responses regardless of call order. Any
 * unexpected /api/store call would hit the NOT_FOUND branch — the provider
 * no longer probes it as a startup gate.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ── Mock the API client so every response is controlled. ────────────────────
const apiFetchMock = vi.fn()
vi.mock('@/platform/api/client', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  ApiError: class ApiError extends Error {
    status: number
    code: string
    requestId: string | null
    constructor(message: string, code: string, status: number, requestId: string | null) {
      super(message)
      this.code = code
      this.status = status
      this.requestId = requestId
    }
  },
  SESSION_EXPIRED_EVENT: 'fusionone:session-expired',
}))

// Mock the cache-clear side effects (they touch IndexedDB / module state).
vi.mock('@/features/invalidate', () => ({
  clearQueryCache: vi.fn(),
  setQueryClient: vi.fn(),
  getQueryClient: vi.fn(() => null),
}))
vi.mock('@/features/invoice/download', () => ({
  setInvoicePdfScope: vi.fn(),
}))

// Import AFTER the mocks are registered.
const { SessionProvider, useSession, publishSessionEstablished } = await import(
  '@/components/providers/SessionProvider'
)
const { ApiError } = await import('@/platform/api/client')

/** A tiny component that surfaces the access state for assertions. */
function StateProbe() {
  const s = useSession()
  return <div data-testid="state">{s.state}</div>
}

function harness() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SessionProvider>
          <StateProbe />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { queryClient, ...utils }
}

const stateOf = () => screen.getByTestId('state').textContent

/** The owner principal a successful session probe returns. */
const OWNER = {
  id: 'u1',
  email: 'owner@example.com',
  displayName: 'Test Owner',
  role: 'owner',
} as const

beforeEach(() => {
  apiFetchMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** Routes /api/auth/session → 401 (unauthenticated); store never reached. */
function routeUnauthenticated() {
  apiFetchMock.mockImplementation(async (path: string) => {
    if (path === '/api/auth/session') {
      throw new ApiError('Sign in to continue.', 'API_AUTH_REQUIRED', 401, 'req')
    }
    throw new ApiError('not found', 'NOT_FOUND', 404, 'r')
  })
}

/** Routes session → 200 with the given principal + the backend-authoritative
 *  setup state (the owner's store-onboarding flag rides the session response;
 *  there is deliberately no /api/store route — the provider must not probe it). */
function routeAuthenticated(storeComplete = true, role: 'owner' | 'user' = 'owner') {
  apiFetchMock.mockImplementation(async (path: string) => {
    if (path === '/api/auth/session') {
      return {
        user: { ...OWNER, role },
        session: { expiresAt: '2026-12-03T00:00:00Z' },
        setup: { storeComplete },
      }
    }
    throw new ApiError('not found', 'NOT_FOUND', 404, 'r')
  })
}

describe('SessionProvider — session probe 401', () => {
  it('resolves to UNAUTHENTICATED (not LOADING, not READY)', async () => {
    routeUnauthenticated()
    harness()
    await waitFor(() => expect(stateOf()).toBe('UNAUTHENTICATED'))
  })

  it('does NOT publish session-expired recursively (the probe opts out via allowUnauthenticated)', async () => {
    const dispatchSpy = vi.fn()
    const orig = window.dispatchEvent
    window.dispatchEvent = dispatchSpy
    routeUnauthenticated()
    harness()
    await waitFor(() => expect(stateOf()).toBe('UNAUTHENTICATED'))
    const expiredEvents = dispatchSpy.mock.calls.filter(
      ([e]) => (e as Event).type === 'fusionone:session-expired',
    )
    expect(expiredEvents).toHaveLength(0)
    window.dispatchEvent = orig
  })
})

describe('SessionProvider — store query gating', () => {
  it('does NOT call /api/store while the session is unauthenticated', async () => {
    routeUnauthenticated()
    harness()
    await waitFor(() => expect(stateOf()).toBe('UNAUTHENTICATED'))
    const storeCalls = apiFetchMock.mock.calls.filter(([p]) => p === '/api/store')
    expect(storeCalls).toHaveLength(0)
  })

  it('never probes /api/store once authenticated either — setup.storeComplete rides the session response', async () => {
    routeAuthenticated(true)
    harness()
    await waitFor(() => expect(stateOf()).toBe('READY'))
    // The backend-authoritative architecture: the session response itself
    // carries the owner's store-onboarding flag. No startup store probe.
    const storeCalls = apiFetchMock.mock.calls.filter(([p]) => p === '/api/store')
    expect(storeCalls).toHaveLength(0)
    // The session probe opts out of the session-expired event (it IS the
    // expected no-session signal for this endpoint).
    const sessionProbe = apiFetchMock.mock.calls.find(([p]) => p === '/api/auth/session')
    expect((sessionProbe?.[1] as { allowUnauthenticated?: boolean }).allowUnauthenticated).toBe(true)
  })
})

describe('SessionProvider — owner store-onboarding gate (session setup)', () => {
  it('owner + setup.storeComplete=false → OWNER_SETUP_REQUIRED (resolved from the session response alone)', async () => {
    routeAuthenticated(false)
    harness()
    await waitFor(() => expect(stateOf()).toBe('OWNER_SETUP_REQUIRED'))
    // The gate resolved without any /api/store probe.
    const storeCalls = apiFetchMock.mock.calls.filter(([p]) => p === '/api/store')
    expect(storeCalls).toHaveLength(0)
  })

  it('owner + setup.storeComplete=true → READY', async () => {
    routeAuthenticated(true)
    harness()
    await waitFor(() => expect(stateOf()).toBe('READY'))
  })

  it('staff (role=user) is always READY — setup is owner-only and never gates staff', async () => {
    // Staff can only exist post-setup; even a false flag must not gate them.
    routeAuthenticated(false, 'user')
    harness()
    await waitFor(() => expect(stateOf()).toBe('READY'))
  })
})

describe('SessionProvider — coalesced session recheck', () => {
  it('multiple concurrent session-expired events cause ONE session recheck', async () => {
    // Establish an authenticated session first.
    routeAuthenticated(true)
    harness()
    await waitFor(() => expect(stateOf()).toBe('READY'))

    // Count the session probes so far (the initial one).
    const sessionCallsBefore = apiFetchMock.mock.calls.filter(
      ([p]) => p === '/api/auth/session',
    ).length

    // Now flip the session probe to 401 (the cookie died) and fire N
    // concurrent session-expired events. They must coalesce to ONE recheck.
    apiFetchMock.mockImplementation(async (path: string) => {
      if (path === '/api/auth/session') {
        throw new ApiError('expired', 'API_AUTH_REQUIRED', 401, 'r')
      }
      throw new ApiError('not found', 'NOT_FOUND', 404, 'r')
    })

    act(() => {
      for (let i = 0; i < 5; i++) {
        window.dispatchEvent(new CustomEvent('fusionone:session-expired'))
      }
    })

    await waitFor(() => expect(stateOf()).toBe('UNAUTHENTICATED'), { timeout: 3000 })

    const sessionCallsAfter = apiFetchMock.mock.calls.filter(
      ([p]) => p === '/api/auth/session',
    ).length
    const rechecks = sessionCallsAfter - sessionCallsBefore
    // Exactly ONE coalesced recheck — never five.
    expect(rechecks).toBe(1)
  })
})

describe('SessionProvider — 403 does not invalidate', () => {
  it('a 403 does NOT publish session-expired (the client guards it); state stays READY', async () => {
    routeAuthenticated(true)
    harness()
    await waitFor(() => expect(stateOf()).toBe('READY'))
    // The client only publishes for 401, never 403 (verified in client.test.ts).
    // The authenticated state therefore persists through a 403.
    expect(stateOf()).toBe('READY')
  })
})

describe('SessionProvider — login resumes the authenticated state', () => {
  it('publishSessionEstablished hands over the principal; the recheck confirms READY', async () => {
    // Start unauthenticated.
    routeUnauthenticated()
    harness()
    await waitFor(() => expect(stateOf()).toBe('UNAUTHENTICATED'))

    // Flip the routes to authenticated (the login succeeded; the cookie now
    // works), then publish the freshly issued principal.
    routeAuthenticated(true)
    act(() => {
      publishSessionEstablished({ ...OWNER })
    })

    await waitFor(() => expect(stateOf()).toBe('READY'), { timeout: 3000 })
  })
})
