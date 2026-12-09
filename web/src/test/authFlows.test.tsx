// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * authentication frontend flow tests (mandate test list): the login two-stage
 * state machine (EMAIL identity only, single email OTP transport), the OTP
 * failure/success paths, the resend (no channel selection anywhere), the
 * forgot-password OTP flow, the account-setup single email flow (password
 * stage gated on preauth nextStep), and the proof that NO query-token flow
 * remains (the login page never reads ?token=, the router has no
 * /set-password route, and the standalone Security page is gone — Profile is
 * the one security surface).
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
const { authErrorCopy } = await import('@/features/auth/errorCopy')

import { ToastProvider } from '@/components/ui/Toast'
import LoginPage from '@/pages/auth/LoginPage'
import ForgotPasswordPage from '@/pages/auth/ForgotPasswordPage'
import AccountSetupPage from '@/pages/auth/AccountSetupPage'
import { UsersManagerDialog } from '@/features/users/UsersManagerDialog'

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
          <Route path="/no-access" element={<div data-testid="no-access">no-access</div>} />
        </Routes>
      </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

const now = Date.now()
const MFA_RESPONSE = {
  mfaRequired: true,
  destinationMask: 'ow•••@example.com',
  challengeExpiresAt: new Date(now + 10 * 60_000).toISOString(),
  transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
  resendAvailableAt: new Date(now - 1000).toISOString(),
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

  it('stage 1 success renders the OTP stage with the masked email destination', async () => {
    routeApi({
      'POST /api/auth/login': (body: { email: string; password: string }) => {
        // The stage-1 request carries email + password ONLY — no channel.
        expect(body).toEqual({ email: 'owner@example.com', password: 'correct-pass' })
        return Promise.resolve(MFA_RESPONSE)
      },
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

  it('renders NO alternate-transport action — resend (email only) is the single delivery control', async () => {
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
    await screen.findByText('ow•••@example.com')
    // No WhatsApp transport selection anywhere on the surface.
    expect(screen.queryByRole('button', { name: /WhatsApp/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Send code to/i })).toBeNull()
    expect(screen.queryByText('WhatsApp')).toBeNull()
    // The resend button exists — the only delivery action.
    expect(screen.getByRole('button', { name: 'Resend code' })).toBeTruthy()
  })

  it('the resend carries NO channel in the request body (the obsolete transport is never named)', async () => {
    routeApi({
      'POST /api/auth/login': () => Promise.resolve(MFA_RESPONSE),
      'POST /api/auth/mfa/send': () =>
        Promise.resolve({
          purpose: 'login_mfa',
          stage: 'otp',
          destinationMask: 'ow•••@example.com',
          challengeExpiresAt: new Date(now + 10 * 60_000).toISOString(),
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          resendAvailableAt: new Date(now + 45_000).toISOString(),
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
      fireEvent.click(screen.getByRole('button', { name: 'Resend code' }))
    })
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/auth/mfa/send',
        expect.objectContaining({ body: {} }),
      )
    })
    const sendCalls = apiFetchMock.mock.calls.filter(([p]) => p === '/api/auth/mfa/send')
    expect(sendCalls).toHaveLength(1)
    expect(JSON.stringify(sendCalls[0][1])).not.toMatch(/channel/i)
  })

  it('ACCOUNT_BLOCKED routes to the blocked page', async () => {
    routeApi({
      'POST /api/auth/login': () =>
        Promise.reject(new ApiError('blocked', 'ACCOUNT_BLOCKED', 403, null)),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'x' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await waitFor(() => expect(screen.getByTestId('blocked')).toBeTruthy())
  })

  it('APP_ACCESS_REQUIRED routes to the no-access page', async () => {
    routeApi({
      'POST /api/auth/login': () =>
        Promise.reject(new ApiError('no app access', 'APP_ACCESS_REQUIRED', 403, null)),
    })
    harness(<LoginPage />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'x' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await waitFor(() => expect(screen.getByTestId('no-access')).toBeTruthy())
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
          destinationMask: 'ow•••@example.com',
          challengeExpiresAt: new Date(now + 10 * 60_000).toISOString(),
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          resendAvailableAt: new Date(now + 30_000).toISOString(),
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

describe('account setup (single email flow)', () => {
  it('identify → email OTP (auto-delivered, no channel choice) → verify → password → complete', async () => {
    // No live transaction on the first visit; onboarding/start opens one.
    let live = false
    routeApi({
      'POST /api/auth/onboarding/start': () => {
        live = true
        return Promise.resolve({ ok: true })
      },
      'GET /api/auth/preauth': () =>
        live
          ? Promise.resolve({
              purpose: 'onboarding',
              stage: 'start',
              transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
              nextStep: 'verify_email',
            })
          : Promise.reject(new ApiError('expired', 'PREAUTH_INVALID', 401, null)),
      'POST /api/auth/mfa/send': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'otp',
          destinationMask: 'ow•••@example.com',
          challengeExpiresAt: new Date(now + 10 * 60_000).toISOString(),
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          resendAvailableAt: new Date(now - 1000).toISOString(),
          nextStep: 'verify_email',
        }),
      'POST /api/auth/onboarding/verify': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'start',
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          nextStep: 'create_password',
        }),
      'POST /api/auth/onboarding/password': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'start',
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          nextStep: 'complete',
        }),
    })
    harness(<AccountSetupPage />, '/account-setup')

    // No channel-selection stage ever renders.
    expect(screen.queryByText(/Where should we send/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /WhatsApp/i })).toBeNull()

    // The first status probe fails closed (no live transaction) → identify.
    expect(await screen.findByText('Identify your account by email, then create your password.')).toBeTruthy()

    // Identify by email.
    fireEvent.change(screen.getByPlaceholderText('you@company.com'), {
      target: { value: 'new.user@example.com' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start Setup' }))
    })
    // The email OTP stage renders directly (the code was auto-delivered).
    expect(await screen.findByText('ow•••@example.com')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Send code to/i })).toBeNull()

    // Verify the email code → nextStep 'create_password' → the password
    // form appears.
    await act(async () => {
      enterOtp('123456')
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
    })
    expect(await screen.findByText('Create your password.')).toBeTruthy()

    const passwords = screen.getAllByPlaceholderText('••••••••')
    await act(async () => {
      fireEvent.change(passwords[0], { target: { value: 'NewPassword#1' } })
      fireEvent.change(passwords[1], { target: { value: 'NewPassword#1' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create Password' }))
    })
    expect(await screen.findByText('Setup complete.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Go to Sign In' })).toBeTruthy()
  })

  it('the password form is gated on preauth nextStep — a verify answer without create_password never shows it', async () => {
    routeApi({
      'GET /api/auth/preauth': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'otp',
          destinationMask: 'ow•••@example.com',
          challengeExpiresAt: new Date(now + 10 * 60_000).toISOString(),
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          resendAvailableAt: new Date(now - 1000).toISOString(),
          nextStep: 'verify_email',
        }),
      'POST /api/auth/onboarding/verify': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'start',
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          nextStep: '',
        }),
    })
    harness(<AccountSetupPage />, '/account-setup')
    expect(await screen.findByText('ow•••@example.com')).toBeTruthy()

    await act(async () => {
      enterOtp('123456')
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
    })
    // No create_password authorization → the password form NEVER renders.
    await waitFor(() => expect(screen.getByText('Setup complete.')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Create Password' })).toBeNull()
  })

  it('resumes an OTP-stage onboarding through the preauth status', async () => {
    routeApi({
      'GET /api/auth/preauth': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'otp',
          destinationMask: 'ow•••@example.com',
          challengeExpiresAt: new Date(now + 10 * 60_000).toISOString(),
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          resendAvailableAt: new Date(now - 1000).toISOString(),
          nextStep: 'verify_email',
        }),
    })
    harness(<AccountSetupPage />, '/account-setup')
    expect(await screen.findByText('ow•••@example.com')).toBeTruthy()
  })

  it('a create_password status renders the password form directly', async () => {
    routeApi({
      'GET /api/auth/preauth': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'start',
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          nextStep: 'create_password',
        }),
    })
    harness(<AccountSetupPage />, '/account-setup')
    expect(await screen.findByText('Create your password.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create Password' })).toBeTruthy()
  })

  it("a no_access nextStep routes to /no-access", async () => {
    routeApi({
      'GET /api/auth/preauth': () =>
        Promise.resolve({
          purpose: 'onboarding',
          stage: 'start',
          transactionExpiresAt: new Date(now + 15 * 60_000).toISOString(),
          nextStep: 'no_access',
        }),
    })
    harness(<AccountSetupPage />, '/account-setup')
    await waitFor(() => expect(screen.getByTestId('no-access')).toBeTruthy())
  })
})

describe('users invite — the phone is ordinary optional text', () => {
  it('submits the phone as plain data; a DUPLICATE phone is accepted (no USER_PHONE_IN_USE)', async () => {
    const onClose = vi.fn()
    const inviteBodies: unknown[] = []
    routeApi({
      'POST /api/users/invite': (body: { email: string; phone?: string; role: string; displayName?: string }) => {
        inviteBodies.push(body)
        // The server stores duplicates — a phone that already exists on
        // another account is NOT rejected anymore.
        return Promise.resolve({})
      },
    })
    harness(<UsersManagerDialog request={{ kind: 'add' }} onClose={onClose} />, '/login')

    const fillInvite = (email: string) => {
      fireEvent.change(screen.getByPlaceholderText('user@example.com'), {
        target: { value: email },
      })
      fireEvent.change(screen.getByPlaceholderText('+919876543210'), {
        target: { value: '+919876543210' },
      })
      fireEvent.change(screen.getByPlaceholderText('Full name'), {
        target: { value: 'Ravi Kumar' },
      })
    }

    // First invite with the phone.
    fillInvite('new.user@example.com')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }))
    })
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))

    // A second invite reusing the SAME phone is accepted too — the
    // number is plain text, never a unique verification surface.
    onClose.mockClear()
    fillInvite('another.user@example.com')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }))
    })
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))

    expect(inviteBodies).toHaveLength(2)
    for (const body of inviteBodies) {
      expect(body).toMatchObject({
        phone: '+919876543210',
        role: 'user',
        displayName: 'Ravi Kumar',
      })
      // No channel/verification fields ride the invite.
      expect(JSON.stringify(body)).not.toMatch(/channel|verified/i)
    }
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

  it('the auth API layer exposes no channel preference or phone contact endpoints', () => {
    // The removed backend surfaces have no frontend client left.
        const source = readFileSync('src/features/auth/api.ts', 'utf8')
    expect(source).not.toMatch(/mfa\/preference/)
    expect(source).not.toMatch(/contacts\/phone/)
    expect(source).not.toMatch(/AuthChannel/)
    expect(source).not.toMatch(/channelLabel/)
  })
})

describe('cooldown math', () => {
  it('cooldownSeconds counts down from the server window and clamps at zero', () => {
    const nowMs = Date.now()
    expect(authApi.cooldownSeconds(new Date(nowMs + 44_000).toISOString(), nowMs)).toBe(44)
    expect(authApi.cooldownSeconds(new Date(nowMs - 5_000).toISOString(), nowMs)).toBe(0)
    expect(authApi.cooldownSeconds(undefined, nowMs)).toBe(0)
  })
})

describe('auth error copy (the centralized mapping)', () => {
  it('maps the email-only transport rejection to deliberate copy', () => {
    const err = new ApiError('msg', 'OTP_CHANNEL_NOT_ALLOWED', 400, null)
    expect(authErrorCopy(err)).toBe('Verification codes are only sent to your email.')
  })

  it('maps email verification to the email-only copy', () => {
    const err = new ApiError('msg', 'EMAIL_VERIFICATION_REQUIRED', 400, null)
    expect(authErrorCopy(err)).toBe('Verify your email before continuing.')
  })

  it('removed phone codes fall through to the calm generic line', () => {
    expect(authErrorCopy(new ApiError('m', 'PHONE_ALREADY_IN_USE', 400, null))).toBe(
      'Something went wrong. Please try again.',
    )
    expect(authErrorCopy(new ApiError('m', 'PHONE_NOT_CONFIGURED', 400, null))).toBe(
      'Something went wrong. Please try again.',
    )
    expect(authErrorCopy(new ApiError('m', 'CONTACT_VERIFICATION_REQUIRED', 400, null))).toBe(
      'Something went wrong. Please try again.',
    )
    expect(authErrorCopy(new ApiError('m', 'OTP_CHANNEL_UNAVAILABLE', 400, null))).toBe(
      'Something went wrong. Please try again.',
    )
  })

  it('non-ApiError inputs resolve to the calm generic line', () => {
    expect(authErrorCopy(new Error('boom'))).toBe('Something went wrong. Please try again.')
  })
})
