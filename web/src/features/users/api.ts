// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * User-management API client (owner-only Go API endpoints) — WEB PLATFORM
 * BINDING.
 *
 * Unified application milestone 2 (batch 4c): the canonical wire types
 * (ManagedUserState, AppRole, AppUserView, the UserApiRow/ UsersResponse
 * shapes, the provisioning and role-change bodies), the endpoint
 * identities and path builders, and the pure view/state derivations moved
 * to @fusion-one/core (domains/users/contracts.ts). This module re-exports
 * them so existing web consumer paths stay stable during the staged consumer
 * migration; what remains here are the TanStack hooks, the apiFetch
 * bindings and the web-specific ApiError→Error toast semantics.
 *
 * Every call goes through the unified cookie-session API client — the Go
 * server re-resolves the caller (owner) on every request; the frontend
 * owner gate is UX only. ApiErrors are re-thrown as plain Errors carrying
 * the SERVER's message so the UI toasts surface it verbatim.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, ApiError, type ApiFetchOptions } from '@/platform/api/client'
import {
  USERS_INVITE_PATH,
  USERS_KEY,
  USERS_PATH,
  userDetailPath,
  userDisablePath,
  userEnablePath,
  userResetPasswordPath,
  userResendInvitePath,
  userRolePath,
  usersFromBody,
  type AppRole,
  type AppUserView,
  type ChangeUserRoleRequestBody,
  type ProvisionInput,
  type ProvisionUserRequestBody,
  type UsersResponse,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export type {
  AppRole,
  AppUserView,
  ManagedUserState,
  ProvisionInput,
  UserApiRow,
  UsersResponse,
} from '@fusion-one/core'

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

/** The owner's managed-user list (server: owner-only, managed users only). */
export async function fetchUsers(signal?: AbortSignal): Promise<AppUserView[]> {
  const body = await call<UsersResponse>(USERS_PATH, { signal })
  return usersFromBody(body)
}

/** Provision a new user: mandatory email, optional phone (plain text —
 *  ordinary profile data, duplicates allowed), role and optional display
 *  name — NO password, nothing pre-verified (the account-setup
 *  notification points at the static /account-setup route; the user
 *  verifies their email through the OTP flow themselves). */
export async function provisionUser(input: ProvisionUserRequestBody): Promise<void> {
  await call(USERS_INVITE_PATH, { method: 'POST', body: input })
}

/** Resend the account-setup notification for a genuinely pending
 *  provisioning (the email points at the static /account-setup route —
 *  no link secret). */
export async function resendInvite(userId: string): Promise<void> {
  await call(userResendInvitePath(userId), { method: 'POST' })
}

/** Block a user (disable — status 'blocked'; enforced server-side, live:
 *  blocking revokes every session the account holds). */
export async function blockUser(userId: string): Promise<void> {
  await call(userDisablePath(userId), { method: 'POST' })
}

/** Unblock a user (enable — status 'active'; role and data untouched). */
export async function unblockUser(userId: string): Promise<void> {
  await call(userEnablePath(userId), { method: 'POST' })
}

/** Notify the user of an admin-requested password reset (they complete it
 *  through the OTP forgot-password flow themselves). */
export async function resetUserPassword(userId: string): Promise<void> {
  await call(userResetPasswordPath(userId), { method: 'POST' })
}

/** Change a user's role (owner ⇄ user; owner-only endpoint, full validation
 *  chain server-side — the dropdown alone never saves anything). */
export async function changeUserRole(userId: string, role: AppRole): Promise<void> {
  const body: ChangeUserRoleRequestBody = { role }
  await call(userRolePath(userId), {
    method: 'POST',
    body,
  })
}

/** Permanently remove a user's account (shared business data is preserved). */
export async function removeUser(userId: string): Promise<void> {
  await call(userDetailPath(userId), { method: 'DELETE' })
}

/** Owner's user list (the server enforces the owner-only rule). */
export function useUsers(enabled: boolean) {
  return useQuery({
    queryKey: USERS_KEY,
    enabled,
    staleTime: 30 * 1000,
    queryFn: ({ signal }) => fetchUsers(signal),
  })
}

/** Shared invalidation: refresh ONLY the users list after a mutation — the
 *  rest of the Profile (and all business data) keeps its cached state. */
function useInvalidateUsers() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: USERS_KEY })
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
