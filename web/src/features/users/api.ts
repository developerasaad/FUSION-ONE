// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * User-management API client (owner-only Go API endpoints).
 *
 * Every call goes through the unified cookie-session API client — the Go
 * server re-resolves the caller (owner) on every request; the frontend
 * owner gate is UX only. ApiErrors are re-thrown as plain Errors carrying
 * the SERVER's message so the UI toasts surface it verbatim.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, ApiError, type ApiFetchOptions } from '@/platform/api/client'

/** Derived onboarding state for a managed user — the backend account-state
 *  rules mirrored for presentation (the backend enforces the real gates):
 *  unverified email → email verification; verified email without a
 *  password → password setup → ready. Blocked is terminal. */
export type ManagedUserState =
  | 'email_verification_required'
  | 'password_setup_required'
  | 'ready'
  | 'blocked'

/** Application roles the owner can assign. NULL is the internal fail-closed
 *  unprovisioned state and is never exposed as a selectable role. */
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

/** GET /api/users row — the Go API's managed-user shape. */
interface GoUserRow {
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

/**
 * One owner-only user-management request. Non-2xx answers throw an Error
 * carrying the server's human message (ApiError.message from the canonical
 * error envelope).
 */
async function call<T>(path: string, init: ApiFetchOptions = {}): Promise<T> {
  try {
    return await apiFetch<T>(path, init)
  } catch (err) {
    if (err instanceof ApiError) throw new Error(err.message)
    throw err
  }
}

/** Derive the onboarding state (the backend account-state rules, mirrored
 *  for presentation only): unverified email → email verification; verified
 *  email without a password → password setup; else ready. */
function deriveState(row: GoUserRow): ManagedUserState {
  if (row.status === 'blocked') return 'blocked'
  if (!row.emailVerified) return 'email_verification_required'
  if (!row.hasPassword) return 'password_setup_required'
  return 'ready'
}

/** Map a Go user row onto the Profile UI's view model. */
function toView(row: GoUserRow): AppUserView {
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
    state: deriveState(row),
  }
}

/** The owner's managed-user list (server: owner-only, managed users only). */
export async function fetchUsers(signal?: AbortSignal): Promise<AppUserView[]> {
  const body = await call<{ users: GoUserRow[] }>('/api/users', { signal })
  return (body.users ?? []).map(toView)
}

/** Provision a new user: mandatory email, optional phone (plain text —
 *  ordinary profile data, duplicates allowed), role and optional display
 *  name — NO password, nothing pre-verified (the account-setup
 *  notification points at the static /account-setup route; the user
 *  verifies their email through the OTP flow themselves). */
export async function provisionUser(input: {
  email: string
  phone?: string
  role?: 'owner' | 'user'
  displayName?: string
}): Promise<void> {
  await call('/api/users/invite', { method: 'POST', body: input })
}

/** Resend the account-setup notification for a genuinely pending
 *  provisioning (the email points at the static /account-setup route —
 *  no link secret). */
export async function resendInvite(userId: string): Promise<void> {
  await call(`/api/users/${encodeURIComponent(userId)}/resend-invite`, { method: 'POST' })
}

/** Block a user (disable — status 'blocked'; enforced server-side, live:
 *  blocking revokes every session the account holds). */
export async function blockUser(userId: string): Promise<void> {
  await call(`/api/users/${encodeURIComponent(userId)}/disable`, { method: 'POST' })
}

/** Unblock a user (enable — status 'active'; role and data untouched). */
export async function unblockUser(userId: string): Promise<void> {
  await call(`/api/users/${encodeURIComponent(userId)}/enable`, { method: 'POST' })
}

/** Notify the user of an admin-requested password reset (they complete it
 *  through the OTP forgot-password flow themselves). */
export async function resetUserPassword(userId: string): Promise<void> {
  await call(`/api/users/${encodeURIComponent(userId)}/reset-password`, { method: 'POST' })
}

/** Change a user's role (owner ⇄ user; owner-only endpoint, full validation
 *  chain server-side — the dropdown alone never saves anything). */
export async function changeUserRole(userId: string, role: AppRole): Promise<void> {
  await call(`/api/users/${encodeURIComponent(userId)}/role`, {
    method: 'POST',
    body: { role },
  })
}

/** Permanently remove a user's account (shared business data is preserved). */
export async function removeUser(userId: string): Promise<void> {
  await call(`/api/users/${encodeURIComponent(userId)}`, { method: 'DELETE' })
}

/** Owner's user list (the server enforces the owner-only rule). */
export function useUsers(enabled: boolean) {
  return useQuery({
    queryKey: ['users'],
    enabled,
    staleTime: 30 * 1000,
    queryFn: ({ signal }) => fetchUsers(signal),
  })
}

/** Shared invalidation: refresh ONLY the users list after a mutation — the
 *  rest of the Profile (and all business data) keeps its cached state. */
function useInvalidateUsers() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: ['users'] })
}

/** The provisioning input the invite modal collects. */
export interface ProvisionInput {
  email: string
  phone?: string
  role: 'owner' | 'user'
  displayName?: string
}

/** Provision a new user (owner-only — the notification email
 *  points at the static /account-setup route). */
export function useInviteUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (input: ProvisionInput) => provisionUser(input),
    onSuccess: () => {
      void invalidate()
    },
  })
}

/** Any single-target owner management mutation (resend/block/unblock/reset/
 *  remove). One factory: identical pending/invalidation semantics. */
export function useUserAction(
  action: (userId: string) => Promise<void>,
): ReturnType<typeof useMutation<void, Error, string>> {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: action,
    onSuccess: () => {
      void invalidate()
    },
  })
}

/** Change a user's role (owner-only). Invalidates the users list so the new
 *  role shows immediately — no page reload. */
export function useChangeUserRole() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: AppRole }) => changeUserRole(userId, role),
    onSuccess: () => {
      void invalidate()
    },
  })
}
