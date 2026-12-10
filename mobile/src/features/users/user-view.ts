// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Shared presentation helpers for the managed-user views — the MOBILE
 * mirror of web/src/features/users/userView.ts: the backend machine states
 * translate the same way on both targets, so the vocabulary lives in ONE
 * place per target and never drifts from the core's derivations.
 */
import type { AppRole, AppUserView, ManagedUserState } from '@fusion-one/core'
import { DANGER, SUCCESS, WARNING } from '@/theme/tokens'

/** Human status labels (the backend machine states, translated). */
export const STATE_LABEL: Record<ManagedUserState, string> = {
  email_verification_required: 'Email verification needed',
  password_setup_required: 'Password setup needed',
  ready: 'Ready',
  blocked: 'Blocked',
}

/**
 * The row's status label. A passwordless account in the email-verification
 * state is a FRESH INVITE — its whole setup is still pending (the email is
 * verified first, the password second); an account that already has a
 * password but an unverified email is a LEGACY account that merely needs
 * the email verified.
 */
export function stateLabel(u: { state: ManagedUserState; hasPassword: boolean }): string {
  if (u.state === 'email_verification_required' && !u.hasPassword) return 'Setup pending'
  return STATE_LABEL[u.state]
}

/** Status dot colors per machine state (the design tokens — the amber /
 *  green / red status register). */
export const STATE_DOT: Record<ManagedUserState, string> = {
  email_verification_required: WARNING,
  password_setup_required: WARNING,
  ready: SUCCESS,
  blocked: DANGER,
}

/** True while the user still owes their first onboarding step — the
 *  resend-setup action is available while setup is incomplete
 *  (!(emailVerified && hasPassword)). */
export function setupPending(u: { state: ManagedUserState }): boolean {
  return u.state === 'email_verification_required' || u.state === 'password_setup_required'
}

/** "Last seen <date>" — null when the account never signed in. */
export function formatLastSeen(u: AppUserView): string | null {
  return u.lastSignInAt
    ? new Date(u.lastSignInAt).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : null
}

/** The row's display name — null when not set yet (never generated from
 *  the email; the email stands alone instead). */
export function rowName(u: AppUserView): string | null {
  const name = u.displayName?.trim()
  return name != null && name.length > 0 ? name : null
}

/** The role pill label. */
export function roleLabel(role: AppRole | null | undefined): string {
  if (role === 'owner') return 'Owner'
  if (role === 'user') return 'User'
  return '—'
}
