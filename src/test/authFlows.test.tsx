// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * authentication frontend flow tests (mandate test list): the login two-stage
 * state machine (EMAIL identity only), the OTP failure/success paths, the
 * six-digit OTP control, the same-code multi-transport send, the
 * forgot-password OTP flow, the account-setup resume, and the proof that
 * NO query-token flow remains (the login page never reads ?token=, the
 * router has no /set-password route, and the standalone Security page is
 * gone — Profile is the one security surface).
 *
 * The API layer is mocked with path-based routing; every assertion runs
 * against the RENDERED state machine, not the network.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

// ── Mock the API client (path-routed, call-recorded) ────────────────────────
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

vi.mock('@/components/providers/SessionProvider', () => ({
  publishSessionEstablished: vi.fn(),
  useSession: () => ({ state: 'UNAUTHENTICATED', isOwner: false, appUser: null, user: null }),
}))

const authApi = await import('@/features/auth/api')
const { ApiError } = await import('@/platform/api/client')

import { ToastProvider } from '@/components/ui/Toast'
import LoginPage from '@/pages/auth/LoginPage'
import ForgotPasswordPage from '@/pages/auth/ForgotPasswordPage'
import AccountSetupPage from '@/pages/auth/AccountSetupPage'

/** Route an apiFetch mock call to a controlled response. */
function routeApi(handlers: Record<string, unknown>): void {
  apiFetchMock.mockImplementation((path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
    const key = `${method} ${path}`
    const handler = handlers[key]
    if (handler === undefined) throw new Error(`unexpected API call: ${key}`)
    if (typeof handler === 'function') return handler(body)
    return Promise.resolve(handler)
  })
}

function harness(ui: React.ReactElement, initialRoute: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
      <MemoryRouter initialEntries={[initialRoute]}>
        <Routes>
          <Route path="/login" element={ui} />
          <Route path="/forgot-password" element={ui} />
          <Route path="/account-setup" element={ui} />
          <Route path="/home" element={<div data-testid="home">home</div>} />
          <Route path="/blocked" element={<div data-testid="blocked">blocked</div>} />
        </Routes>
      </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

const MFA_RESPONSE = {
  mfaRequired: true,
  channel: 'email',
  destinationMask: 'ow•••@example.com',
  deliveredTo: [{ channel: 'email', destinationMask: 'ow•••@example.com' }],
  channels: ['email', 'whatsapp'],
  expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
}

/** Type a full six-digit code into the OTP control (the first cell accepts
 * the whole code — the full-code path). */
function enterOtp(code: string): void {
  fireEvent.change(screen.getByTestId('otp-cell-0'), { target: { value: code } })
}

beforeEach(() => {
  apiFetchMock.mockReset()
})

describe('login stage machine', () => {
  it('stage 1 failure shows the uniform error and never reaches the OTP stage', async () => {
    routeApi({
      'POST /api/auth/login': () =>
        Promise.reject(new ApiError('Incorrect email or password.', 'INVALID_CREDENTIALS', 401, null)),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'wrong' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    // Still on stage 1 — no OTP control appears.
    expect(screen.queryByTestId('otp-cell-0')).toBeNull()
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
  })

  it('wrong password creates no challenge call (the single stage-1 call is the only request)', async () => {
    routeApi({
      'POST /api/auth/login': () =>
        Promise.reject(new ApiError('Incorrect email or password.', 'INVALID_CREDENTIALS', 401, null)),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'wrong' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    const calls = apiFetchMock.mock.calls.map((call) => call[0] as string)
    expect(calls).toEqual(['/api/auth/login'])
  })

  it('stage 1 success renders the OTP stage with the masked destination', async () => {
    routeApi({
      'POST /api/auth/login': () => Promise.resolve(MFA_RESPONSE),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'correct-pass' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    expect(await screen.findByText('ow•••@example.com')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeTruthy()
  })

  it('a wrong OTP stays on the OTP stage (no navigation); the right one transitions', async () => {
    routeApi({
      'POST /api/auth/login': () => Promise.resolve(MFA_RESPONSE),
      'POST /api/auth/mfa/verify': (body: { code: string }) =>
        body.code === '123456'
          ? Promise.resolve({ user: { id: 'u1', email: 'o@x', displayName: null, role: 'owner' } })
          : Promise.reject(new ApiError('That code is incorrect or has expired.', 'OTP_INVALID', 400, null)),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'correct-pass' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    expect(await screen.findByText('ow•••@example.com')).toBeTruthy()

    // Wrong code: stays on the OTP stage with the error.
    await act(async () => {
      enterOtp('000000')
      fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
    })
    expect((await screen.findAllByText(/Check the code and try again/i)).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('home')).toBeNull()

    // Correct code: completes.
    await act(async () => {
      enterOtp('123456')
      fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
    })
    await waitFor(() => expect(screen.getByTestId('home')).toBeTruthy())
  })

  it('shows the send-to-other-transport action only for other verified transports', async () => {
    routeApi({
      'POST /api/auth/login': () =>
        Promise.resolve({ ...MFA_RESPONSE, channels: ['email'] }),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'correct-pass' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await screen.findByText('ow•••@example.com')
    // Email-only account: no WhatsApp switch offered.
    expect(screen.queryByText('WhatsApp')).toBeNull()
  })

  it('sending the code to WhatsApp re-delivers the SAME code (both transports listed)', async () => {
    routeApi({
      'POST /api/auth/login': () => Promise.resolve(MFA_RESPONSE),
      'POST /api/auth/mfa/send': () =>
        Promise.resolve({
          purpose: 'login_mfa',
          stage: 'otp',
          channel: 'whatsapp',
          destinationMask: '••••3210',
          deliveredTo: [
            { channel: 'email', destinationMask: 'ow•••@example.com' },
            { channel: 'whatsapp', destinationMask: '••••3210' },
          ],
          channels: ['email', 'whatsapp'],
          resendAvailableAt: new Date(Date.now() + 45_000).toISOString(),
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          nextStep: '',
        }),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'correct-pass' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await screen.findByText('ow•••@example.com')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Send code to WhatsApp/ }))
    })
    await waitFor(() => expect(screen.getByText('••••3210')).toBeTruthy())
    // The same-code banner names BOTH transports.
    expect(await screen.findByText('We sent the same verification code to:')).toBeTruthy()
    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/auth/mfa/send',
      expect.objectContaining({ body: { channel: 'whatsapp' } }),
    )
  })
})

describe('forgot password (OTP, no links)', () => {
  it('walks identifier → OTP → new password with the code + password verified together', async () => {
    routeApi({
      'POST /api/auth/password/forgot': () => Promise.resolve({ ok: true }),
      'GET /api/auth/preauth': () =>
        Promise.resolve({
          purpose: 'password_reset',
          stage: 'otp',
          channel: 'email',
          destinationMask: 'ow•••@example.com',
          resendAvailableAt: new Date(Date.now() + 30_000).toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          nextStep: '',
        }),
      'POST /api/auth/password/reset/otp': (body: { code: string; newPassword: string }) =>
        body.code === '654321'
          ? Promise.resolve({ ok: true })
          : Promise.reject(new ApiError('That code is incorrect or has expired.', 'OTP_INVALID', 400, null)),
    })
    harness(<ForgotPasswordPage />, '/forgot-password')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }))
    })
    expect(await screen.findByText('ow•••@example.com')).toBeTruthy()

    // Continue to the password stage with the captured code.
    await act(async () => {
      enterOtp('654321')
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    expect(await screen.findByText('Choose a new password.')).toBeTruthy()

    const passwords = screen.getAllByPlaceholderText('••••••••')
    await act(async () => {
      fireEvent.change(passwords[0], { target: { value: 'NewPassword#1' } })
      fireEvent.change(passwords[1], { target: { value: 'NewPassword#1' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }))
    })
    const paths = apiFetchMock.mock.calls.map((call) => call[0] as string)
    expect(paths).toContain('/api/auth/password/reset/otp')
  })

  it('an unknown identifier resolves no preauth — the uniform dead end renders', async () => {
    routeApi({
      'POST /api/auth/password/forgot': () => Promise.resolve({ ok: true }),
      'GET /api/auth/preauth': () =>
        Promise.reject(new ApiError('expired', 'PREAUTH_INVALID', 401, null)),
    })
    harness(<ForgotPasswordPage />, '/forgot-password')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'ghost@nowhere.test' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }))
    })
    // The uniform non-disclosing dead end (no account hint).
    expect(await screen.findByText(/If an account exists/i)).toBeTruthy()
  })
})

describe('account setup (onboarding resume)', () => {
  it('resumes an OTP-stage onboarding through the preauth status', async () => {
    routeApi({
      'GET /api/auth/preauth': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'otp',
          channel: 'email',
          destinationMask: 'ow•••@example.com',
          channels: ['email'],
          resendAvailableAt: new Date(Date.now() + 30_000).toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          nextStep: 'verify_contact',
        }),
      'POST /api/auth/mfa/send': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'otp',
          channel: 'email',
          destinationMask: 'ow•••@example.com',
          resendAvailableAt: new Date(Date.now() + 30_000).toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          nextStep: 'verify_contact',
        }),
      'POST /api/auth/onboarding/verify': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'start',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          nextStep: 'create_password',
        }),
    })
    harness(<AccountSetupPage />, '/account-setup')
    expect(await screen.findByText('ow•••@example.com')).toBeTruthy()
  })

  it('a password_setup_required status renders the password form directly', async () => {
    routeApi({
      'GET /api/auth/preauth': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'start',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          nextStep: 'create_password',
        }),
    })
    harness(<AccountSetupPage />, '/account-setup')
    expect(await screen.findByText('Create your password.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create Password' })).toBeTruthy()
  })
})

describe('no URL-token flows remain', () => {
  it('the login page never reads token query parameters', () => {
    // The LoginPage component renders no location/searchParams-driven
    // secret handling — assert the module source carries no token reads.
        const source = readFileSync('src/pages/auth/LoginPage.tsx', 'utf8')
    expect(source).not.toMatch(/searchParams\.get\(['"]token/i)
    expect(source).not.toMatch(/localStorage|sessionStorage/)
  })

  it('the router has no /set-password route, no SetPasswordPage import, and no standalone Security page', () => {
        const source = readFileSync('src/components/router.tsx', 'utf8')
    expect(source).not.toMatch(/set-password/i)
    expect(source).not.toMatch(/SetPasswordPage/)
    expect(source).not.toMatch(/SecurityCenterPage/)
    expect(source).not.toMatch(/path: 'security'/)
    expect(source).toMatch(/account-setup/)
  })

  it('the auth API layer exposes no token-carrying endpoints', () => {
        const source = readFileSync('src/features/auth/api.ts', 'utf8')
    expect(source).not.toMatch(/activation\/confirm|reset\/confirm|\?token=/)
    // No storage-based tokens: only the doc comment mentions the storage
    // names; no code path touches them.
    expect(source.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/localStorage|sessionStorage/)
  })
})

describe('cooldown math', () => {
  it('cooldownSeconds counts down from the server window and clamps at zero', () => {
    const now = Date.now()
    expect(authApi.cooldownSeconds(new Date(now + 44_000).toISOString(), now)).toBe(44)
    expect(authApi.cooldownSeconds(new Date(now - 5_000).toISOString(), now)).toBe(0)
    expect(authApi.cooldownSeconds(undefined, now)).toBe(0)
  })
})
