// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The ONE centralized mapping from stable backend machine error codes to
 * deliberate product copy — the MOBILE binding of the web target's
 * errorCopy model (web/src/features/auth/errorCopy.ts). The copy is the
 * SAME deliberate wording on every target; the backend owns the stable
 * machine codes; no screen ever matches raw code strings or renders
 * internal auth terminology — every user-visible authentication error on
 * the mobile application flows through here.
 */
import { ApiError } from '@/platform/api/client'
import { apiErrorDiagnostics } from '@fusion-one/core'

/** Deliberate product copy for a stable backend code. */
const CODE_COPY: Record<string, string> = {
  OTP_INVALID: "That code isn't correct. Check the code and try again.",
  OTP_EXPIRED: 'This code has expired. Send a new code to continue.',
  OTP_ATTEMPT_LIMIT: 'Too many incorrect attempts. Send a new code to continue.',
  OTP_ATTEMPTS_EXHAUSTED: 'Too many incorrect attempts. Send a new code to continue.',
  OTP_SEND_LIMIT: 'Too many codes requested. Please start again.',
  OTP_RESEND_COOLDOWN: 'Please wait a moment before requesting another code.',
  OTP_CHANNEL_NOT_ALLOWED: 'Verification codes are only sent to your email.',
  OTP_DELIVERY_UNAVAILABLE: "We couldn't send the verification code. Try again.",
  PREAUTH_INVALID: 'This security operation has expired. Start again.',
  RECENT_VERIFICATION_REQUIRED: 'For your security, verify your identity before continuing.',
  EMAIL_VERIFICATION_REQUIRED: 'Verify your email before continuing.',
  ACCOUNT_BLOCKED: 'This account has been blocked.',
  INVALID_CREDENTIALS: 'That email or password is incorrect. Try again.',
  API_RATE_LIMITED: 'Too many attempts. Try again in a few minutes.',
  EMAIL_ALREADY_IN_USE: 'That email address is already in use.',
  SESSION_CURRENT_NOT_REVOKABLE: 'Use sign out for the current session.',
  SESSION_NOT_FOUND: 'That session no longer exists.',
  PASSWORD_ALREADY_SET: 'A password already exists. Use reset password instead.',
  API_REQUEST_INVALID: 'Please check your details and try again.',
  CSRF_ORIGIN_REJECTED:
    'The server blocked this request as a security check. This app and the server may need matching updates — please try again after updating FUSION ONE.',
}

/** Human copy for any error: the deliberate mapping when the backend code
 *  is known, else a calm generic line (never provider internals, never
 *  stack traces, never raw machine codes). */
export function authErrorCopy(err: unknown): string {
  if (err instanceof ApiError) {
    const copy = CODE_COPY[err.code]
    if (copy) return copy
  }
  return 'Something went wrong. Please try again.'
}

/**
 * The SAFE diagnostic line for a failed authentication request (null when
 * the failure is not a classified ApiError): the shared core's
 * safe-fields-only contract — HTTP status · stable code · request id.
 * Deliberately carries NOTHING about the request itself (no passwords,
 * OTPs, cookies, tokens, bodies or identifiers); the request id is the
 * server's own support-correlation key, returned in every error envelope
 * and exposed to clients by design. Screens surface it as a small muted
 * line BESIDE the deliberate copy so a failure can be reported precisely.
 */
export function authErrorDiagnostics(err: unknown): string | null {
  return apiErrorDiagnostics(err)
}
