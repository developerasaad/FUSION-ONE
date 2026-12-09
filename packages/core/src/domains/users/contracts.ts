// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — users domain contracts (shared core).
 *
 * The canonical wire types, request-body types, endpoint identities and pure
 * derivations of the user-administration domain (the owner-only
 * managed-user surface): the managed-user list, the account-setup
 * provisioning invitation, and the per-user administration actions (resend
 * setup, block/unblock, admin-requested password reset, role change,
 * removal). Every call goes through the unified cookie-session API client —
 * the server re-resolves the caller (owner) on every request; a client-side
 * owner gate is UX only, and the backend enforces the real account-state
 * rules.
 *
 * `ManagedUserState` is the backend account-state machine MIRRORED for
 * presentation only — the backend enforces the real gates (unverified email
 * → email verification; verified email without a password → password setup
 * → ready; blocked is terminal). The provisioning body carries NO password
 * and nothing pre-verified: the notification email points at the static
 * /account-setup route and the user verifies their email through the OTP
 * flow themselves; the phone is ordinary optional profile text (plain data,
 * duplicates allowed — never a unique verification surface).
 *
 * Moved here from web/src/features/users/api.ts (unified application
 * milestone 2, batch 4c). Web re-exports keep existing consumer paths
 * stable during the staged migration; the web module keeps only the
 * TanStack hooks, the apiFetch bindings and the web-specific
 * ApiError→Error toast semantics.
 */

// ── Wire types ──────────────────────────────────────────────────────────────

/**
 * Derived onboarding state for a managed user — the backend account-state
 * rules mirrored for presentation (the backend enforces the real gates):
 * unverified email → email verification; verified email without a
 * password → password setup → ready. Blocked is terminal.
 */
export type ManagedUserState =
  | 'email_verification_required'
  | 'password_setup_required'
  | 'ready'
  | 'blocked'

/**
 * Application roles the owner can assign. NULL is the internal fail-closed
 * unprovisioned state and is never exposed as a selectable role.
 */
export type AppRole = 'owner' | 'user'

/** A managed user row — exactly the fields the Profile UI needs. */
export interface AppUserView {
  id: string
  email: string | null
  /** Personal display name (null = not set yet; never generated from email). */
  displayName: string | null
  userType: 'owner' | 'user' | null
  status: 'active' | 'blocked'
  /** True once the user created a password through account setup. */
  hasPassword: boolean
  /** True once the account's email is verified. */
  emailVerified: boolean
  /** Ordinary optional profile text (never a verification surface). */
  phoneNumber: string | null
  createdAt: string | null
  lastSignInAt: string | null
  state: ManagedUserState
}

/** One GET /api/users row — the Go API's managed-user shape (moved under
 *  the domain's established `*ApiRow` name; the web module's former local
 *  `GoUserRow`). */
export interface UserApiRow {
  id: string
  email: string
  displayName: string | null
  role: 'owner' | 'user' | null
  status: 'active' | 'blocked'
  /** True once the user created a password through account setup. */
  hasPassword: boolean
  /** True once the account's email is verified. */
  emailVerified: boolean
  /** Ordinary optional profile text. */
  phoneNumber: string | null
  createdAt: string
  lastSignInAt: string | null
}

/** The GET /api/users response body — the owner's managed-user list. */
export interface UsersResponse {
  users: UserApiRow[]
}

// ── Provisioning (invite) ───────────────────────────────────────────────────

/** The invitation input the invite modal collects (the role is always
 *  chosen — the app-side shape the invite mutation consumes). */
export interface ProvisionInput {
  email: string
  phone?: string
  role: AppRole
  displayName?: string
}

/**
 * The POST /api/users/invite request body — mandatory email, optional phone
 * (plain text — ordinary profile data, duplicates allowed), role and
 * optional display name: NO password, nothing pre-verified (the
 * account-setup notification points at the static /account-setup route; the
 * user verifies their email through the OTP flow themselves). The role is
 * optional on the wire (the backend defaults an omitted role).
 */
export interface ProvisionUserRequestBody {
  email: string
  phone?: string
  role?: AppRole
  displayName?: string
}

// ── Role change ──────────────────────────────────────────────────────────────

/** The POST /api/users/{id}/role request body (owner ⇄ user; owner-only
 *  endpoint, full validation chain server-side). */
export interface ChangeUserRoleRequestBody {
  role: AppRole
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (list) — the managed-user list base endpoint. */
export const USERS_PATH = '/api/users'

/** POST — provision a new user (the account-setup invitation). */
export const USERS_INVITE_PATH = '/api/users/invite'

/** POST — resend the account-setup notification for a genuinely pending
 *  provisioning (the email points at the static /account-setup route — no
 *  link secret). */
export function userResendInvitePath(userId: string): string {
  return `${USERS_PATH}/${encodeURIComponent(userId)}/resend-invite`
}

/** POST — block a user (disable — status 'blocked'; enforced server-side,
 *  live: blocking revokes every session the account holds). */
export function userDisablePath(userId: string): string {
  return `${USERS_PATH}/${encodeURIComponent(userId)}/disable`
}

/** POST — unblock a user (enable — status 'active'; role and data
 *  untouched). */
export function userEnablePath(userId: string): string {
  return `${USERS_PATH}/${encodeURIComponent(userId)}/enable`
}

/** POST — notify the user of an admin-requested password reset (they
 *  complete it through the OTP forgot-password flow themselves). */
export function userResetPasswordPath(userId: string): string {
  return `${USERS_PATH}/${encodeURIComponent(userId)}/reset-password`
}

/** POST — change a user's role (owner ⇄ user). */
export function userRolePath(userId: string): string {
  return `${USERS_PATH}/${encodeURIComponent(userId)}/role`
}

/** DELETE (remove) — the route-ID-first per-user endpoint (the owner's
 *  permanent account removal; shared business data is preserved). */
export function userDetailPath(userId: string): string {
  return `${USERS_PATH}/${encodeURIComponent(userId)}`
}

// ── Pure response derivations ───────────────────────────────────────────────

/**
 * Derive the onboarding state (the backend account-state rules, mirrored
 * for presentation only): unverified email → email verification; verified
 * email without a password → password setup; else ready. The ONE canonical
 * derivation, so no application target re-implements it.
 */
export function deriveManagedUserState(row: UserApiRow): ManagedUserState {
  if (row.status === 'blocked') return 'blocked'
  if (!row.emailVerified) return 'email_verification_required'
  if (!row.hasPassword) return 'password_setup_required'
  return 'ready'
}

/**
 * Map a managed-user row onto the Profile UI's view model — the ONE
 * canonical derivation, so no application target re-implements it.
 */
export function toUserView(row: UserApiRow): AppUserView {
  return {
    id: row.id,
    email: row.email ?? null,
    displayName: row.displayName ?? null,
    userType: row.role,
    status: row.status,
    hasPassword: row.hasPassword,
    emailVerified: row.emailVerified,
    phoneNumber: row.phoneNumber ?? null,
    createdAt: row.createdAt ?? null,
    lastSignInAt: row.lastSignInAt ?? null,
    state: deriveManagedUserState(row),
  }
}

/**
 * Derive the managed-user list from the /api/users response body — the ONE
 * canonical derivation (a missing list settles to the empty array; each row
 * maps to the application's view shape), so no application target
 * re-implements the `?? []` boundary.
 */
export function usersFromBody(body: UsersResponse): AppUserView[] {
  return (body.users ?? []).map(toUserView)
}
