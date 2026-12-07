// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Shared presentation helpers for the managed-user views — the inline
 * Team & access list (UsersList) and the action dialogs
 * (UsersManagerDialog) both translate the backend machine states the same
 * way, so the vocabulary lives in ONE place.
 */
import type { AppUserView, ManagedUserState } from '@/features/users/api'

/** Human status labels (the backend machine states, translated). */
export const STATE_LABEL: Record<ManagedUserState, string> = {
  pending_verification: 'Setup pending',
  password_setup_required: 'Password setup needed',
  email_verification_required: 'Email verification needed',
  ready: 'Ready',
  blocked: 'Blocked',
}

/** Status dot colors per machine state. */
export const STATE_DOT: Record<ManagedUserState, string> = {
  pending_verification: 'bg-amber-500',
  password_setup_required: 'bg-amber-500',
  email_verification_required: 'bg-amber-500',
  ready: 'bg-emerald-500',
  blocked: 'bg-rose-500',
}

/** True while the user still owes their first onboarding step. */
export function setupPending(u: { state: ManagedUserState }): boolean {
  return u.state === 'pending_verification' || u.state === 'password_setup_required'
}

/** "Last seen <date>" — null when the account never signed in. */
export function formatLastSeen(u: AppUserView): string | null {
  return u.lastSignInAt
    ? new Date(u.lastSignInAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : null
}

/** The row's display name — null when not set yet (never generated from
 *  the email; the email stands alone instead). */
export function rowName(u: AppUserView): string | null {
  const name = u.displayName?.trim()
  return name && name.length > 0 ? name : null
}
