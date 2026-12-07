// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Authentication API client — the password + mandatory OTP MFA flows.
 *
 * Every call rides the unified cookie-session API client. The PRE-AUTH
 * state lives in the HttpOnly `fusion_preauth` cookie (set by the server
 * on stage-1 responses): the browser NEVER sees, stores, or echoes the
 * preauth token — no localStorage, no sessionStorage, no URL parameter
 * ever carries authentication state.
 *
 * Email is the ONLY account identity (login, forgot-password, and
 * account-setup lookups). One preauth transaction owns ONE active OTP
 * challenge whose code is channel-agnostic: "send the current code to
 * email / WhatsApp" re-delivers the SAME still-active code through
 * another VERIFIED transport.
 *
 * Backend contract (server/internal/domain/authentication/http.go):
 *   POST /api/auth/login              email+password → MFA stage (first code
 *                                     through the preferred verified transport)
 *   POST /api/auth/mfa/verify         code → session (channel-agnostic)
 *   POST /api/auth/mfa/send           deliver the CURRENT code through a
 *                                     verified transport (same code); mint a
 *                                     new one only when the current is unusable
 *   GET  /api/auth/preauth            safe resume state (any purpose)
 *   POST /api/auth/password/forgot    uniform start (decoy-safe)
 *   POST /api/auth/password/reset/otp code + newPassword (revokes sessions)
 *   POST /api/auth/onboarding/start   email → onboarding preauth
 *   POST /api/auth/onboarding/verify  code → contact verified
 *   POST /api/auth/onboarding/password newPassword (first password)
 *   POST /api/auth/identity/send      recent-verification code (session-scoped)
 *   POST /api/auth/identity/verify    code → refreshes the session's proof
 *   GET  /api/auth/sessions           the user's active sessions
 *   DELETE /api/auth/sessions/:id     revoke one session
 *   POST /api/auth/mfa/preference     preferred verification method
 *   POST /api/auth/contacts/email/change    email change start (fresh-proof gated)
 *   POST /api/auth/contacts/email/confirm   code → persist new email
 *   POST /api/auth/contacts/phone           phone add/change start
 *   POST /api/auth/contacts/phone/confirm   code → persist new phone
 *   POST /api/auth/contacts/phone/remove    remove the optional phone
 */
import { apiFetch, ApiError } from '@/platform/api/client'

/** The channels a verification code can ride. */
export type AuthChannel = 'email' | 'whatsapp'

/** The backend-derived account access state (account_state.go). */
export type AccountAccessState =
  | 'contact_verification_required'
  | 'password_setup_required'
  | 'email_verification_required'
  | 'ready'
  | 'blocked'

/** One transport the current code was delivered through (masked). */
export interface DeliveredDestination {
  channel: AuthChannel
  destinationMask: string
}

/** Stage-1 login answer: the MFA challenge to complete (never a session). */
export interface LoginMfaResponse {
  mfaRequired: true
  channel: AuthChannel
  destinationMask: string
  deliveredTo: DeliveredDestination[]
  channels: AuthChannel[]
  resendAvailableAt?: string
  expiresAt: string
}

/** Stage-1 login answer for an incomplete account: onboarding routing. */
export interface LoginOnboardingResponse {
  mfaRequired: false
  onboarding: {
    state: AccountAccessState
    nextStep: 'verify_contact' | 'create_password' | 'verify_email' | 'complete'
  }
}

export type LoginStageResponse = LoginMfaResponse | LoginOnboardingResponse

/** The safe preauth resume state (GET /api/auth/preauth). */
export interface PreauthStatus {
  purpose:
    | 'login_mfa'
    | 'password_reset'
    | 'onboarding'
    | 'email_change'
    | 'phone_change'
    | 'step_up'
  stage: 'start' | 'otp'
  channel?: AuthChannel
  destinationMask?: string
  channels?: AuthChannel[]
  deliveredTo?: DeliveredDestination[]
  resendAvailableAt?: string
  expiresAt: string
  nextStep: 'verify_contact' | 'create_password' | 'verify_email' | 'complete' | ''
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
  mfaChannel: AuthChannel | null
  current: boolean
}

/** The caller's own contact + verification state (Profile security). */
export interface ContactState {
  email: string
  emailVerified: boolean
  phoneNumber: string | null
  phoneVerified: boolean
  preferredMfaChannel: AuthChannel | null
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

/** Stage 2: verify the OTP (channel-agnostic — the code alone) → the
 * session principal. */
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

/** Send the CURRENT code of the caller's preauth transaction through a
 * verified transport (empty channel = the current one). The SAME
 * still-usable code is re-delivered; a new one is minted only when the
 * current code is no longer usable. Purpose-agnostic (the preauth cookie
 * carries the flow). */
export function sendCurrentCode(channel?: AuthChannel): Promise<PreauthStatus> {
  return apiFetch('/api/auth/mfa/send', {
    method: 'POST',
    body: channel ? { channel } : {},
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
 * identity; a phone number never identifies an account). Uniform {ok:true}. */
export function onboardingStart(email: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/onboarding/start', {
    method: 'POST',
    body: { email },
    allowUnauthenticated: true,
  })
}

/** Verify the onboarding code → the contact becomes verified. */
export function onboardingVerify(code: string): Promise<PreauthStatus> {
  return apiFetch('/api/auth/onboarding/verify', {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
  })
}

/** Create the FIRST password (only after a contact is verified). */
export function onboardingSetPassword(newPassword: string): Promise<PreauthStatus> {
  return apiFetch('/api/auth/onboarding/password', {
    method: 'POST',
    body: { newPassword },
    allowUnauthenticated: true,
  })
}

/** Start the recent identity verification (the reusable verification
 * dialog's backend): a code is delivered through a VERIFIED transport
 * (empty channel = the preferred valid one). */
export function startIdentityVerification(channel?: AuthChannel): Promise<PreauthStatus> {
  return apiFetch('/api/auth/identity/send', {
    method: 'POST',
    body: channel ? { channel } : {},
  })
}

/** Complete the identity verification: the code refreshes the CURRENT
 * session's proof of identity; the paused operation resumes. */
export function completeIdentityVerification(code: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/identity/verify', {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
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

/** Set the preferred verification method (must be a verified channel). */
export function setPreferredMfaChannel(channel: AuthChannel): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/mfa/preference', { method: 'POST', body: { channel } })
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

/** Confirm the email change with the code from the NEW address. */
export function confirmEmailChange(code: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/contacts/email/confirm', {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
  })
}

/** Phone add/change start — the OTP goes to the NEW number. */
export function startPhoneChange(newPhone: string): Promise<PreauthStatus> {
  return apiFetch('/api/auth/contacts/phone', {
    method: 'POST',
    body: { newPhone },
  })
}

/** Confirm the phone change with the code from the NEW number. */
export function confirmPhoneChange(code: string): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/contacts/phone/confirm', {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
  })
}

/** Remove the optional WhatsApp security contact (the preferred method
 * atomically falls back to email when it was WhatsApp). */
export function removePhone(): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/contacts/phone/remove', { method: 'POST' })
}

/** Human label for a channel. */
export function channelLabel(channel: AuthChannel): string {
  return channel === 'whatsapp' ? 'WhatsApp' : 'Email'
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
