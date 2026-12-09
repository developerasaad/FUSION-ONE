// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Self-service profile update — the focused PUT /api/auth/profile client
 * the Profile "Edit profile" modal uses.
 *
 * Security: the endpoint is the narrow self-update boundary on the Go API —
 * the server resolves the caller from the cookie session and accepts only
 * displayName and phoneNumber. There is no client-supplied identity and no
 * token involvement. Phone numbers are ordinary optional profile text:
 * an OMITTED field keeps the current value; phoneNumber:'' clears it.
 */
import { apiFetch, ApiError } from '@/platform/api/client'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { validateDisplayName, DISPLAY_NAME_MAX_LENGTH } from '@/features/profile/display-name'
import { PROFILE_PATH } from '@fusion-one/core'

/** Plain-text phone numbers are capped at 32 characters (the server rule). */
export const PHONE_NUMBER_MAX_LENGTH = 32

/** Only the fields the caller wants to change — omitted = keep. */
export interface ProfileUpdateInput {
  displayName?: string
  /** Plain text; '' clears the number. */
  phoneNumber?: string
}

export type ProfileUpdateResult = { ok: true } | { ok: false; message: string }

/** Validate against the same rules the server enforces. */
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
  if (invalid) return { ok: false, message: invalid }

  const body: ProfileUpdateInput = {}
  if (input.displayName !== undefined) body.displayName = input.displayName.trim()
  if (input.phoneNumber !== undefined) body.phoneNumber = input.phoneNumber.trim()

  try {
    await apiFetch<ProfileResponse>(PROFILE_PATH, {
      method: 'PUT',
      body,
    })
    return { ok: true }
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 400) {
        return {
          ok: false,
          message: `Please check your details and try again (names up to ${DISPLAY_NAME_MAX_LENGTH} characters).`,
        }
      }
      return { ok: false, message: authErrorCopy(err) }
    }
    return { ok: false, message: 'Could not save your profile. Please try again.' }
  }
}
