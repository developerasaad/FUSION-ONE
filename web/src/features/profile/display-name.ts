// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Self-service display-name update — the ONE mechanism both /profile-setup
 * and the Profile name edit use (the profile is completed/changed only
 * through the NORMAL application session).
 *
 * Security: PUT /api/auth/profile is the narrow self-update boundary on the
 * Go API — the server resolves the caller from the cookie session and
 * accepts only displayName and phoneNumber (this module owns the
 * name-only path; the name+phone path lives in ./api); there is no
 * client-supplied identity and no setup-token involvement (an
 * invitation/recovery token can never write the name).
 *
 * Validation mirrors the server contract exactly: trim → non-empty →
 * maximum 80 characters. The server additionally normalizes and enforces
 * the same rule (400 API_REQUEST_INVALID with a human message).
 */
import { apiFetch, ApiError } from '@/platform/api/client'
import { PROFILE_PATH } from '@fusion-one/core'

export const DISPLAY_NAME_MAX_LENGTH = 80

export type DisplayNameUpdateResult =
  | { ok: true; displayName: string }
  | { ok: false; message: string }

/** Trim + validate against the same rule the server enforces. */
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

/** Map a failed update to a human-readable message — raw server errors
 *  are never surfaced to the user. */
function mapUpdateError(err: ApiError): string {
  if (err.status === 400) {
    return `That name is not valid. Use 1–${DISPLAY_NAME_MAX_LENGTH} characters (after trimming).`
  }
  return 'Could not save your name. Please try again.'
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
 * Update the caller's own display name. Resolves ONLY after confirmed
 * server success (the returned row is authoritative); a failure keeps the
 * previous value untouched and carries a mapped message. The endpoint is
 * self-scoped — the userId argument is kept for the call-site signature.
 */
export async function updateOwnDisplayName(
  _userId: string,
  rawName: string,
): Promise<DisplayNameUpdateResult> {
  const { valid, value, message } = validateDisplayName(rawName)
  if (!valid) return { ok: false, message: message! }

  try {
    const body = await apiFetch<ProfileResponse>(PROFILE_PATH, {
      method: 'PUT',
      body: { displayName: value },
    })
    const stored = body.user?.displayName
    return {
      ok: true,
      displayName: typeof stored === 'string' && stored.trim().length > 0 ? stored : value,
    }
  } catch (err) {
    if (err instanceof ApiError) return { ok: false, message: mapUpdateError(err) }
    return { ok: false, message: 'Could not save your name. Please try again.' }
  }
}
