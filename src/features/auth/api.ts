// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Authentication API client — the password + mandatory EMAIL OTP MFA flows.
 *
 * Every call rides the unified cookie-session API client. The PRE-AUTH
 * state lives in the HttpOnly `fusion_preauth` cookie (set by the server
 * on stage-1 responses): the browser NEVER sees, stores, or echoes the
 * preauth token — no localStorage, no sessionStorage, no URL parameter
 * ever carries authentication state.
 *
 * Email is the ONLY account identity AND the ONLY verification transport:
 * one preauth transaction owns ONE active OTP challenge whose code always
 * rides email. There is no channel selection anywhere — a request that
 * still carries a channel is rejected by the backend
 * (OTP_CHANNEL_NOT_ALLOWED). Phone numbers are ordinary optional profile
 * text (never a verification surface).
 *
 * Backend contract (server/internal/domain/authentication/http.go):
 *   POST /api/auth/login              email+password → MFA stage (first code
 *                                     already delivered to email)
 *   POST /api/auth/mfa/verify         code → session
 *   POST /api/auth/mfa/send           deliver the CURRENT code to email
 *                                     (same code; a new one only when the
 *                                     current is unusable)
 *   GET  /api/auth/preauth            safe resume state (any purpose)
 *   POST /api/auth/password/forgot    uniform start (decoy-safe)
 *   POST /api/auth/password/reset/otp code + newPassword (revokes sessions)
 *   POST /api/auth/onboarding/start   email → onboarding preauth
 *   POST /api/auth/onboarding/verify  code → email ownership proven
 *   POST /api/auth/onboarding/password newPassword (first password)
 *   POST /api/auth/identity/send      recent-verification code (session-scoped)
 *   POST /api/auth/identity/verify    code → refreshes the session's proof
 *   GET  /api/auth/sessions           the user's active sessions
 *   DELETE /api/auth/sessions/:id     revoke one session
 *   POST /api/auth/contacts/email/change    email change start (fresh-proof gated)
 *   POST /api/auth/contacts/email/confirm  code → persist new email (session required)
 */
import { apiFetch, ApiError } from '@/platform/api/client'

/** The backend-derived account access state (account_state.go). */
export type AccountAccessState =
  | 'email_verification_required'
  | 'password_setup_required'
  | 'app_access_required'
  | 'ready'
  | 'blocked'

/** Stage-1 login answer: the MFA challenge to complete (never a session). */
export interface LoginMfaResponse {
  mfaRequired: true
  /** Masked email destination the code went to. */
  destinationMask: string
  /** RFC3339 — when the active OTP challenge expires. */
  challengeExpiresAt: string
  /** RFC3339 — when the whole preauth transaction expires. */
  transactionExpiresAt: string
  /** RFC3339 — when the next resend is allowed (absent = now). */
  resendAvailableAt?: string
}

/** Stage-1 login answer for an incomplete account: onboarding routing. */
export interface LoginOnboardingResponse {
  mfaRequired: false
  onboarding: {
    state: AccountAccessState
    nextStep: string
  }
}

export type LoginStageResponse = LoginMfaResponse | LoginOnboardingResponse

/** The safe preauth resume state (GET /api/auth/preauth). */
export interface PreauthStatus {
  purpose: 'login_mfa' | 'password_reset' | 'onboarding' | 'email_change' | 'step_up'
  stage: 'start' | 'otp'
  destinationMask?: string
  challengeExpiresAt?: string
  transactionExpiresAt: string
  resendAvailableAt?: string
  nextStep: 'verify_email' | 'create_password' | 'no_access' | 'complete' | ''
}

/** One listed session (GET /api/auth/sessions). */
export interface SessionView {
  id: string
  createdAt: string
  lastSeenAt: string | null
  ip: string | null
  userAgent: string | null
  /** How the session was authenticated (every live session carries MFA
   * provenance; the nullable type mirrors the API contract). */
  authMethod: 'password_mfa' | null
  /** The transport the session's MFA rode — email for every live session. */
  mfaChannel: 'email' | null
  current: boolean
}

/** The caller's own contact + verification state (Profile account card). */
export interface ContactState {
  email: string
  emailVerified: boolean
  /** Ordinary optional profile text — never a verification surface. */
  phoneNumber: string | null
  /** Whether the session's proof of identity is fresh (sensitive
   * operations proceed without an extra identity verification). */
  verificationFresh: boolean
  verificationWindowEndsAt?: string
}

/** Stage 1: EMAIL (the only account identity) + password → the MFA
 * challenge (or onboarding routing). */
export function loginStage1(email: string, password: string): Promise<LoginStageResponse> {
  return apiFetch<LoginStageResponse>('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    allowUnauthenticated: true,
  })
}

/** Stage 2: verify the OTP (the code alone) → the session principal. */
export interface SessionPrincipal {
  id: string
  email: string
  displayName: string | null
  role: string
}

export function verifyMfa(code: string): Promise<{ user: SessionPrincipal }> {
  return apiFetch('/api/auth/mfa/verify', {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
  })
}

/** Send the CURRENT code of the caller's preauth transaction to email
 * (the only transport). The SAME still-usable code is re-delivered; a new
 * one is minted only when the current code is no longer usable.
 * Purpose-agnostic (the preauth cookie carries the flow). */
export function sendCurrentCode(): Promise<PreauthStatus> {
  return apiFetch('/api/auth/mfa/send', {
    method: 'POST',
    body: {},
    allowUnauthenticated: true,
  })
}

/** Resume the current preauth state after a refresh (any purpose). */
export function fetchPreauthStatus(): Promise<PreauthStatus> {
  return apiFetch<PreauthStatus>('/api/auth/preauth', { allowUnauthenticated: true })
}

/** Forgot-password start (EMAIL identity) — the answer is ALWAYS uniform
 * {ok:true}. */
export function forgotPasswordStart(email: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/password/forgot', {
    method: 'POST',
    body: { email },
    allowUnauthenticated: true,
  })
}

/** Complete the reset: code + new password (revokes ALL sessions). */
export function resetPasswordWithOtp(code: string, newPassword: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/password/reset/otp', {
    method: 'POST',
    body: { code, newPassword },
    allowUnauthenticated: true,
  })
}

/** Account-setup start by EMAIL (the provisioned account's mandatory
 * identity). Uniform {ok:true}. */
export function onboardingStart(email: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/onboarding/start', {
    method: 'POST',
    body: { email },
    allowUnauthenticated: true,
  })
}

/** Verify the onboarding code → email ownership is proven (the SAME
 * transaction continues; nextStep becomes 'create_password'). */
export function onboardingVerify(code: string): Promise<PreauthStatus> {
  return apiFetch('/api/auth/onboarding/verify', {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
  })
}

/** Create the FIRST password (only when the trusted transaction authorizes
 * it — preauth nextStep 'create_password'). */
export function onboardingSetPassword(newPassword: string): Promise<PreauthStatus> {
  return apiFetch('/api/auth/onboarding/password', {
    method: 'POST',
    body: { newPassword },
    allowUnauthenticated: true,
  })
}

/** Start the recent identity verification (the reusable verification
 * dialog's backend): a code is delivered to the verified email address,
 * bound to the initiating session. */
export function startIdentityVerification(): Promise<PreauthStatus> {
  return apiFetch('/api/auth/identity/send', {
    method: 'POST',
    body: {},
  })
}

/** Complete the identity verification: the code refreshes the CURRENT
 * session's proof of identity; the paused operation resumes. */
export function completeIdentityVerification(code: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/identity/verify', {
    method: 'POST',
    body: { code },
  })
}

/** The caller's own contact + verification state. */
export function fetchContacts(): Promise<ContactState> {
  return apiFetch('/api/auth/contacts')
}

/** The user's active sessions (Profile security). */
export function fetchSessions(): Promise<{ sessions: SessionView[] }> {
  return apiFetch('/api/auth/sessions')
}

/** Revoke one of the user's OTHER sessions (sign-out owns the current). */
export function revokeSession(sessionId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
}

/** Change the account password (requires a fresh proof of identity + the
 * current password; revokes every OTHER session). */
export function changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/password/change', {
    method: 'POST',
    body: { currentPassword, newPassword },
  })
}

/** Email change start — the OTP goes to the NEW address (prove-before-
 * persist; the old verified email stays trusted until the proof). */
export function startEmailChange(newEmail: string): Promise<PreauthStatus> {
  return apiFetch('/api/auth/contacts/email/change', {
    method: 'POST',
    body: { newEmail },
  })
}

/** Confirm the email change with the code from the NEW address (requires
 * the authenticated session). */
export function confirmEmailChange(code: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/contacts/email/confirm', {
    method: 'POST',
    body: { code },
  })
}

/** The cooldown seconds remaining until the resend window opens. */
export function cooldownSeconds(availableAt: string | undefined, now = Date.now()): number {
  if (!availableAt) return 0
  const remaining = Math.ceil((new Date(availableAt).getTime() - now) / 1000)
  return remaining > 0 ? remaining : 0
}

/** True when the ApiError is the fail-closed preauth answer (expired,
 * consumed, cancelled, or never existed — restart the flow). */
export function isPreauthInvalid(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'PREAUTH_INVALID'
}

/** True when the code was wrong/expired/exhausted (uniform answer). */
export function isOtpInvalid(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'OTP_INVALID'
}

/** True when the operation requires a fresh proof of identity (the
 * reusable verification dialog opens; the operation resumes after it). */
export function isRecentVerificationRequired(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'RECENT_VERIFICATION_REQUIRED'
}
