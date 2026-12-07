// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The ONE centralized mapping from stable backend machine error codes to
 * deliberate product copy. The frontend owns human wording; the backend
 * owns stable machine codes. No page or component ever matches raw
 * code strings or renders internal auth terminology — every user-visible
 * authentication/security error flows through here.
 */
import { ApiError } from '@/platform/api/client'

/** Deliberate product copy for a stable backend code. */
const CODE_COPY: Record<string, string> = {
  OTP_INVALID: "That code isn't correct. Check the code and try again.",
  OTP_EXPIRED: 'This code has expired. Send a new code to continue.',
  OTP_ATTEMPT_LIMIT: 'Too many incorrect attempts. Send a new code to continue.',
  OTP_ATTEMPTS_EXHAUSTED: 'Too many incorrect attempts. Send a new code to continue.',
  OTP_SEND_LIMIT: 'Too many codes requested. Please start again.',
  OTP_RESEND_COOLDOWN: 'Please wait a moment before requesting another code.',
  OTP_CHANNEL_UNAVAILABLE: 'That delivery method is not available for your account.',
  OTP_DELIVERY_UNAVAILABLE: "We couldn't send the verification code. Try again.",
  PREAUTH_INVALID: 'This security operation has expired. Start again.',
  RECENT_VERIFICATION_REQUIRED: 'For your security, verify your identity before continuing.',
  EMAIL_VERIFICATION_REQUIRED: 'Verify your email to finish setting up your account.',
  CONTACT_VERIFICATION_REQUIRED: 'Verify your email or WhatsApp before continuing.',
  ACCOUNT_BLOCKED: 'This account has been blocked.',
  INVALID_CREDENTIALS: 'That email or password is incorrect. Try again.',
  API_RATE_LIMITED: 'Too many attempts. Try again in a few minutes.',
  EMAIL_ALREADY_IN_USE: 'That email address is already in use.',
  PHONE_ALREADY_IN_USE: 'That phone number is already in use.',
  PHONE_NOT_CONFIGURED: 'No WhatsApp number is configured on this account.',
  SESSION_CURRENT_NOT_REVOKABLE: 'Use sign out for the current session.',
  SESSION_NOT_FOUND: 'That session no longer exists.',
  PASSWORD_ALREADY_SET: 'A password already exists. Use reset password instead.',
  API_REQUEST_INVALID: 'Please check your details and try again.',
}

/** Human copy for any error: the deliberate mapping when the backend code
 * is known, else a calm generic line (never provider internals, never
 * stack traces, never raw machine codes). */
export function authErrorCopy(err: unknown): string {
  if (err instanceof ApiError) {
    const copy = CODE_COPY[err.code]
    if (copy) return copy
  }
  return 'Something went wrong. Please try again.'
}
