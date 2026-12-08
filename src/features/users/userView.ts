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
  email_verification_required: 'Email verification needed',
  password_setup_required: 'Password setup needed',
  ready: 'Ready',
  blocked: 'Blocked',
}

/** The row's status label. A passwordless account in the
 * email-verification state is a FRESH INVITE — its whole setup is still
 * pending (the email is verified first, the password second); an account
 * that already has a password but an unverified email is a LEGACY account
 * that merely needs the email verified. */
export function stateLabel(u: { state: ManagedUserState; hasPassword: boolean }): string {
  if (u.state === 'email_verification_required' && !u.hasPassword) return 'Setup pending'
  return STATE_LABEL[u.state]
}

/** Status dot colors per machine state. */
export const STATE_DOT: Record<ManagedUserState, string> = {
  email_verification_required: 'bg-amber-500',
  password_setup_required: 'bg-amber-500',
  ready: 'bg-emerald-500',
  blocked: 'bg-rose-500',
}

/** True while the user still owes their first onboarding step — the
 * resend-setup action is available while setup is incomplete
 * (!(emailVerified && hasPassword)). */
export function setupPending(u: { state: ManagedUserState }): boolean {
  return u.state === 'email_verification_required' || u.state === 'password_setup_required'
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
