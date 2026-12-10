// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Authentication API client — the password + mandatory EMAIL OTP MFA flows
 * (MOBILE PLATFORM BINDING over the shared core seam).
 *
 * Every endpoint identity and wire type comes from @fusion-one/core
 * (auth/session.ts — LOGIN_PATH, MFA_VERIFY_PATH, MFA_SEND_PATH and the
 * flow body types). The web target's binding is the behavioral reference
 * (web/src/features/auth/api.ts — loginStage1 / verifyMfa / sendCurrentCode);
 * the names here are the mobile slice's own vocabulary (login / verifyOtp /
 * resendOtp) over the identical wire contract.
 *
 * WIRE CONTRACT (the exact stages, read from the core seam):
 *   Stage 1 — POST /api/auth/login {email, password}
 *     → LoginStageResponse:
 *        • mfaRequired: true  → the OTP challenge (destinationMask,
 *          challengeExpiresAt, transactionExpiresAt, optional
 *          resendAvailableAt). The FIRST code was already delivered to the
 *          account's email. NO session exists yet.
 *        • mfaRequired: false → the account is incomplete
 *          (onboarding: {state, nextStep}) — the account-setup lifecycle
 *          owns verification; the mobile slice routes this answer to the
 *          store-setup surface (§34 parity note).
 *   Stage 2 — POST /api/auth/mfa/verify {code}
 *     → {user: SessionPrincipal} — the session cookie is set. There is NO
 *       challenge identifier on the wire: the preauth HttpOnly cookie the
 *       server set at stage 1 IS the active challenge identity (the task's
 *       "challengeId" does not exist client-side — deliberately: no
 *       authentication state ever reaches application JavaScript).
 *   Resend — POST /api/auth/mfa/send {}
 *     → PreauthStatus — re-delivers the CURRENT code to email (a new code
 *       is minted only when the current one is no longer usable).
 *
 * Email is the ONLY account identity and the ONLY verification transport.
 * There is no channel selection anywhere and no phone numbers.
 */
import { apiFetch, ApiError } from '@/platform/api/client'
import {
  LOGIN_PATH,
  MFA_SEND_PATH,
  MFA_VERIFY_PATH,
  type LoginStageResponse,
  type PreauthStatus,
  type SessionPrincipal,
} from '@fusion-one/core'

export type { LoginMfaResponse, LoginOnboardingResponse, LoginStageResponse, PreauthStatus, SessionPrincipal } from '@fusion-one/core'

/** Stage 1: EMAIL (the only account identity) + password → the MFA
 *  challenge (or onboarding routing for an incomplete account). */
export function login(email: string, password: string): Promise<LoginStageResponse> {
  return apiFetch<LoginStageResponse>(LOGIN_PATH, {
    method: 'POST',
    body: { email, password },
    allowUnauthenticated: true,
  })
}

/** Stage 2: verify the OTP (the code alone — the preauth cookie owns the
 *  active challenge identity) → the session principal. */
export function verifyOtp(code: string): Promise<{ user: SessionPrincipal }> {
  return apiFetch(MFA_VERIFY_PATH, {
    method: 'POST',
    body: { code },
    allowUnauthenticated: true,
  })
}

/** Re-deliver the CURRENT code of the caller's preauth transaction to email
 *  (the only transport; a new code only when the current is unusable). */
export function resendOtp(): Promise<PreauthStatus> {
  return apiFetch<PreauthStatus>(MFA_SEND_PATH, {
    method: 'POST',
    body: {},
    allowUnauthenticated: true,
  })
}

/** The cooldown seconds remaining until the resend window opens. */
export function cooldownSeconds(availableAt: string | undefined, now = Date.now()): number {
  if (!availableAt) return 0
  const remaining = Math.ceil((new Date(availableAt).getTime() - now) / 1000)
  return remaining > 0 ? remaining : 0
}

/** True when the ApiError is the fail-closed preauth answer (expired,
 *  consumed, cancelled, or never existed — restart the flow). */
export function isPreauthInvalid(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'PREAUTH_INVALID'
}

/** True when the code was wrong/expired/exhausted (uniform answer). */
export function isOtpInvalid(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'OTP_INVALID'
}
