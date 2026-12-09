// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Authentication API client — the password + mandatory EMAIL OTP MFA flows
 * (WEB PLATFORM BINDING).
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
 *
 * Unified application milestone 2 (batch 5a): the canonical endpoint
 * identities and the flow wire body types live in @fusion-one/core
 * (auth/session.ts — the session-lifecycle seam). This module re-exports
 * them so existing web consumer paths stay stable during the staged
 * consumer migration; the apiFetch call functions below are the web
 * transport bindings, and the cooldown derivation + the ApiError-code
 * guards stay web-side (they map the transport's errors to flow
 * behavior — errorCopy owns their human wording).
 */
import { apiFetch, ApiError } from '@/platform/api/client'
import {
  CONTACTS_EMAIL_CHANGE_PATH,
  CONTACTS_EMAIL_CONFIRM_PATH,
  CONTACTS_PATH,
  IDENTITY_SEND_PATH,
  IDENTITY_VERIFY_PATH,
  LOGIN_PATH,
  MFA_SEND_PATH,
  MFA_VERIFY_PATH,
  ONBOARDING_PASSWORD_PATH,
  ONBOARDING_START_PATH,
  ONBOARDING_VERIFY_PATH,
  PASSWORD_CHANGE_PATH,
  PASSWORD_FORGOT_PATH,
  PASSWORD_RESET_OTP_PATH,
  PREAUTH_PATH,
  SESSIONS_PATH,
  sessionRevokePath,
  type ContactState,
  type LoginStageResponse,
  type PreauthStatus,
  type SessionPrincipal,
  type SessionView,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export type {
  AccountAccessState,
  ContactState,
  LoginMfaResponse,
  LoginOnboardingResponse,
  LoginStageResponse,
  PreauthStatus,
  SessionPrincipal,
  SessionView,
} from '@fusion-one/core'

/** Stage 1: EMAIL (the only account identity) + password → the MFA
 *  challenge (or onboarding routing). */
export function loginStage1(email: string, password: string): Promise<LoginStageResponse> {
  return apiFetch<LoginStageResponse>(LOGIN_PATH, {
    method: 'POST',
    body: { email, password },
    allowUnauthenticated: true,
  })
}

/** Stage 2: verify the OTP (the code alone) → the session principal. */
export function verifyMfa(code: string): Promise<{ user: SessionPrincipal }> {
  return apiFetch(MFA_VERIFY_PATH, {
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
  return apiFetch(MFA_SEND_PATH, {
    method: 'POST',
    body: {},
    allowUnauthenticated: true,
  })
}

/** Resume the current preauth state after a refresh (any purpose). */
export function fetchPreauthStatus(): Promise<PreauthStatus> {
  return apiFetch<PreauthStatus>(PREAUTH_PATH, { allowUnauthenticated: true })
}

/** Forgot-password start (EMAIL identity) — the answer is ALWAYS uniform
 * {ok:true}. */
export function forgotPasswordStart(email: string): Promise<{ ok: boolean }> {
  return apiFetch(PASSWORD_FORGOT_PATH, {
    method: 'POST',
    body: { email },
    allowUnauthenticated: true,
  })
}

/** Complete the reset: code + new password (revokes ALL sessions). */
export function resetPasswordWithOtp(code: string, newPassword: string): Promise<{ ok: boolean }> {
  return apiFetch(PASSWORD_RESET_OTP_PATH, {
    method: 'POST',
    body: { code, newPassword },
    allowUnauthenticated: true,
  })
}

/** Account-setup start by EMAIL (the provisioned account's mandatory
 * identity). Uniform {ok:true}. */
export function onboardingStart(email: string): Promise<{ ok: boolean }> {
  return apiFetch(ONBOARDING_START_PATH, {
    method: 'POST',
    body: { email },
    allowUnauthenticated: true,
  })
}

/** Verify the onboarding code → email ownership is proven (the SAME
 * transaction continues; nextStep becomes 'create_password'). */
export function onboardingVerify(code: string): Promise<PreauthStatus> {
  return apiFetch(ONBOARDING_VERIFY_PATH, {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
  })
}

/** Create the FIRST password (only when the trusted transaction authorizes
 * it — preauth nextStep 'create_password'). */
export function onboardingSetPassword(newPassword: string): Promise<PreauthStatus> {
  return apiFetch(ONBOARDING_PASSWORD_PATH, {
    method: 'POST',
    body: { newPassword },
    allowUnauthenticated: true,
  })
}

/** Start the recent identity verification (the reusable verification
 * dialog's backend): a code is delivered to the verified email address,
 * bound to the initiating session. */
export function startIdentityVerification(): Promise<PreauthStatus> {
  return apiFetch(IDENTITY_SEND_PATH, {
    method: 'POST',
    body: {},
  })
}

/** Complete the identity verification: the code refreshes the CURRENT
 * session's proof of identity; the paused operation resumes. */
export function completeIdentityVerification(code: string): Promise<{ ok: boolean }> {
  return apiFetch(IDENTITY_VERIFY_PATH, {
    method: 'POST',
    body: { code },
  })
}

/** The caller's own contact + verification state. */
export function fetchContacts(): Promise<ContactState> {
  return apiFetch(CONTACTS_PATH)
}

/** The user's active sessions (Profile security). */
export function fetchSessions(): Promise<{ sessions: SessionView[] }> {
  return apiFetch(SESSIONS_PATH)
}

/** Revoke one of the user's OTHER sessions (sign-out owns the current). */
export function revokeSession(sessionId: string): Promise<{ ok: boolean }> {
  return apiFetch(sessionRevokePath(sessionId), { method: 'DELETE' })
}

/** Change the account password (requires a fresh proof of identity + the
 * current password; revokes every OTHER session). */
export function changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
  return apiFetch(PASSWORD_CHANGE_PATH, {
    method: 'POST',
    body: { currentPassword, newPassword },
  })
}

/** Email change start — the OTP goes to the NEW address (prove-before-
 * persist; the old verified email stays trusted until the proof). */
export function startEmailChange(newEmail: string): Promise<PreauthStatus> {
  return apiFetch(CONTACTS_EMAIL_CHANGE_PATH, {
    method: 'POST',
    body: { newEmail },
  })
}

/** Confirm the email change with the code from the NEW address (requires
 * the authenticated session). */
export function confirmEmailChange(code: string): Promise<{ ok: boolean }> {
  return apiFetch(CONTACTS_EMAIL_CONFIRM_PATH, {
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
