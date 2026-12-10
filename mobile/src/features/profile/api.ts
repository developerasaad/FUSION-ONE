// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Self-service profile + security API bindings (MOBILE PLATFORM BINDING) —
 * the mobile mirror of the web target's features/profile/api.ts +
 * features/auth/api.ts's security slice, over the canonical endpoint
 * identities in @fusion-one/core (auth/session.ts): the profile self-update
 * (PUT /api/auth/profile — displayName + optional phoneNumber ONLY), the
 * contacts read, the sessions list + revocation, the password change, the
 * email replacement (prove-before-persist: the OTP goes to the NEW address)
 * and the recent-verification proof flow (identity send/verify).
 *
 * Email is the ONLY verification transport everywhere; phone numbers are
 * ordinary optional profile text (never a verification surface).
 */
import { apiFetch, ApiError } from '@/platform/api/client'
import { cooldownSeconds } from '@/features/auth/api'
import {
  CONTACTS_EMAIL_CHANGE_PATH,
  CONTACTS_EMAIL_CONFIRM_PATH,
  CONTACTS_PATH,
  IDENTITY_SEND_PATH,
  IDENTITY_VERIFY_PATH,
  MFA_SEND_PATH,
  PASSWORD_CHANGE_PATH,
  PROFILE_PATH,
  SESSIONS_PATH,
  sessionRevokePath,
  type ContactState,
  type PreauthStatus,
  type SessionView,
} from '@fusion-one/core'

// ── The caller's own contacts + sessions ────────────────────────────────────

/** The cache identities (the same spellings the web target uses). */
export const profileKeys = {
  contacts: ['auth', 'contacts'] as const,
  sessions: ['auth', 'sessions'] as const,
}

/** The caller's own contact + verification state. */
export function fetchContacts(): Promise<ContactState> {
  return apiFetch<ContactState>(CONTACTS_PATH)
}

/** The user's active sessions (Profile security). */
export function fetchSessions(): Promise<{ sessions: SessionView[] }> {
  return apiFetch<{ sessions: SessionView[] }>(SESSIONS_PATH)
}

/** Revoke one of the user's OTHER sessions (sign-out owns the current). */
export function revokeSession(sessionId: string): Promise<{ ok: boolean }> {
  return apiFetch(sessionRevokePath(sessionId), { method: 'DELETE' })
}

// ── The profile self-update ─────────────────────────────────────────────────

export const DISPLAY_NAME_MAX_LENGTH = 80

/** Plain-text phone numbers are capped at 32 characters (the server rule). */
export const PHONE_NUMBER_MAX_LENGTH = 32

/** Only the fields the caller wants to change — omitted = keep. */
export interface ProfileUpdateInput {
  displayName?: string
  /** Plain text; '' clears the number. */
  phoneNumber?: string
}

export type ProfileUpdateResult = { ok: true } | { ok: false; message: string }

/** Validate against the same rules the server enforces (the web target's
 *  display-name contract, mirrored). */
export function validateDisplayName(
  raw: string,
): { valid: boolean; value: string; message: string | null } {
  const value = raw.trim()
  if (value.length === 0) {
    return { valid: false, value, message: 'Please enter your name.' }
  }
  if (value.length > DISPLAY_NAME_MAX_LENGTH) {
    return {
      valid: false,
      value,
      message: `Names are limited to ${DISPLAY_NAME_MAX_LENGTH} characters.`,
    }
  }
  return { valid: true, value, message: null }
}

/** Validate the full profile-update input (the server's rules, mirrored). */
function validateInput(input: ProfileUpdateInput): string | null {
  if (input.displayName !== undefined) {
    const { valid, message } = validateDisplayName(input.displayName)
    if (!valid) return message
  }
  if (input.phoneNumber !== undefined && input.phoneNumber.trim().length > PHONE_NUMBER_MAX_LENGTH) {
    return `Phone numbers are limited to ${PHONE_NUMBER_MAX_LENGTH} characters.`
  }
  return null
}

/** PUT /api/auth/profile — {user: {id, email, displayName, role}}. */
interface ProfileResponse {
  user: {
    id: string
    email: string
    displayName: string | null
    role: string
  }
}

/**
 * Update the caller's own profile. Resolves ONLY after confirmed server
 * success; a failure keeps the previous values untouched and carries a
 * mapped message. The body carries ONLY the provided fields — the server
 * keeps the omitted ones.
 */
export async function updateOwnProfile(input: ProfileUpdateInput): Promise<ProfileUpdateResult> {
  const invalid = validateInput(input)
  if (invalid != null) return { ok: false, message: invalid }

  const body: ProfileUpdateInput = {}
  if (input.displayName !== undefined) body.displayName = input.displayName.trim()
  if (input.phoneNumber !== undefined) body.phoneNumber = input.phoneNumber.trim()

  try {
    await apiFetch<ProfileResponse>(PROFILE_PATH, { method: 'PUT', body })
    return { ok: true }
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 400) {
        return {
          ok: false,
          message: `Please check your details and try again (names up to ${DISPLAY_NAME_MAX_LENGTH} characters).`,
        }
      }
      return { ok: false, message: 'Could not save your profile. Please try again.' }
    }
    return { ok: false, message: 'Could not save your profile. Please try again.' }
  }
}

// ── Password change ─────────────────────────────────────────────────────────

/** Change the account password (requires a fresh proof of identity + the
 *  current password; revokes every OTHER session). */
export function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: boolean }> {
  return apiFetch(PASSWORD_CHANGE_PATH, {
    method: 'POST',
    body: { currentPassword, newPassword },
  })
}

// ── Email replacement (prove-before-persist) ────────────────────────────────

/** Email change start — the OTP goes to the NEW address (the old verified
 *  email stays trusted until the proof). */
export function startEmailChange(newEmail: string): Promise<PreauthStatus> {
  return apiFetch<PreauthStatus>(CONTACTS_EMAIL_CHANGE_PATH, {
    method: 'POST',
    body: { newEmail },
  })
}

/** Confirm the email change with the code from the NEW address (requires
 *  the authenticated session). */
export function confirmEmailChange(code: string): Promise<{ ok: boolean }> {
  return apiFetch(CONTACTS_EMAIL_CONFIRM_PATH, {
    method: 'POST',
    body: { code },
  })
}

// ── The recent-verification proof (identity send/verify) ────────────────────

/** Start the recent identity verification (a code to the verified email
 *  address, bound to the initiating session). */
export function startIdentityVerification(): Promise<PreauthStatus> {
  return apiFetch<PreauthStatus>(IDENTITY_SEND_PATH, {
    method: 'POST',
    body: {},
  })
}

/** Complete the identity verification: the code refreshes the CURRENT
 *  session's proof of identity; the paused operation resumes. */
export function completeIdentityVerification(code: string): Promise<{ ok: boolean }> {
  return apiFetch(IDENTITY_VERIFY_PATH, {
    method: 'POST',
    body: { code },
  })
}

/** Re-deliver the CURRENT code of the caller's preauth transaction to email
 *  (the only transport; the same code unless unusable). */
export function sendCurrentCode(): Promise<PreauthStatus> {
  return apiFetch<PreauthStatus>(MFA_SEND_PATH, {
    method: 'POST',
    body: {},
    allowUnauthenticated: true,
  })
}

/** True when the operation requires a fresh proof of identity (the reusable
 *  verification flow opens; the operation resumes after it). */
export function isRecentVerificationRequired(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'RECENT_VERIFICATION_REQUIRED'
}

export { cooldownSeconds }
export type { PreauthStatus, SessionView, ContactState }
