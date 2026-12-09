// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  USERS_INVITE_PATH,
  USERS_PATH,
  deriveManagedUserState,
  toUserView,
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
  type ManagedUserState,
  type ProvisionInput,
  type ProvisionUserRequestBody,
  type UserApiRow,
  type UsersResponse,
} from './contracts'

/** One canonical managed-user row (the Go API's managed-user shape). */
const row: UserApiRow = {
  id: 'user-1',
  email: 'ravi@example.com',
  displayName: 'Ravi Kumar',
  role: 'user',
  status: 'active',
  hasPassword: true,
  emailVerified: true,
  phoneNumber: '+919876543210',
  createdAt: '2026-05-01T00:00:00Z',
  lastSignInAt: null,
}

describe('users contracts — endpoint identities', () => {
  it('exposes the canonical list and invite endpoint identities', () => {
    expect(USERS_PATH).toBe('/api/users')
    expect(USERS_INVITE_PATH).toBe('/api/users/invite')
  })

  it('encodes the per-user action path segments exactly like the inline construction', () => {
    expect(userResendInvitePath('user-1')).toBe('/api/users/user-1/resend-invite')
    expect(userDisablePath('user-1')).toBe('/api/users/user-1/disable')
    expect(userEnablePath('user-1')).toBe('/api/users/user-1/enable')
    expect(userResetPasswordPath('user-1')).toBe('/api/users/user-1/reset-password')
    expect(userRolePath('user-1')).toBe('/api/users/user-1/role')
    expect(userDetailPath('user-1')).toBe('/api/users/user-1')
  })

  it('encodes ids exactly like encodeURIComponent (the previous inline construction)', () => {
    expect(userDetailPath('user 9')).toBe('/api/users/user%209')
    expect(userDisablePath('a/b&c')).toBe('/api/users/a%2Fb%26c/disable')
  })
})

describe('users contracts — the pure derivations', () => {
  it('mirrors the backend account-state rules for presentation (blocked is terminal)', () => {
    expect(deriveManagedUserState({ ...row, status: 'blocked' })).toBe('blocked')
    expect(deriveManagedUserState({ ...row, emailVerified: false })).toBe('email_verification_required')
    expect(deriveManagedUserState({ ...row, emailVerified: true, hasPassword: false })).toBe('password_setup_required')
    expect(deriveManagedUserState(row)).toBe('ready')
  })

  it('maps a managed-user row onto the Profile UI view model', () => {
    const view: AppUserView = toUserView(row)
    expect(view).toEqual({
      id: 'user-1',
      email: 'ravi@example.com',
      displayName: 'Ravi Kumar',
      userType: 'user',
      status: 'active',
      hasPassword: true,
      emailVerified: true,
      phoneNumber: '+919876543210',
      createdAt: '2026-05-01T00:00:00Z',
      lastSignInAt: null,
      state: 'ready',
    })
  })

  it('derives the list with the canonical missing-list fallback', () => {
    const body: UsersResponse = { users: [row, { ...row, id: 'user-2', role: null, emailVerified: false }] }
    expect(usersFromBody(body)).toHaveLength(2)
    expect(usersFromBody(body)[1].state).toBe('email_verification_required')
    expect(usersFromBody(body)[1].userType).toBeNull()
    expect(
      usersFromBody({ users: undefined as unknown as UsersResponse['users'] }),
    ).toEqual([])
  })
})

describe('users contracts — request body types', () => {
  it('accepts the exact provisioning wire body the invite modal sends (no password, nothing pre-verified)', () => {
    const body: ProvisionUserRequestBody = {
      email: 'new.user@example.com',
      phone: '+919876543210',
      role: 'user',
      displayName: 'Ravi Kumar',
    }
    expect(body).toEqual({
      email: 'new.user@example.com',
      phone: '+919876543210',
      role: 'user',
      displayName: 'Ravi Kumar',
    })
    // No channel/verification fields ride the invite.
    expect(JSON.stringify(body)).not.toMatch(/channel|verified|password/i)
  })

  it('accepts the app-side invite input (the role is always chosen) and the role-change body', () => {
    const input: ProvisionInput = { email: 'owner2@example.com', role: 'owner' }
    const change: ChangeUserRoleRequestBody = { role: 'owner' }
    expect(input.role).toBe('owner')
    expect('phone' in input).toBe(false)
    expect(change.role).toBe('owner')
  })
})

describe('users contracts — the vocabularies', () => {
  it('keeps the onboarding-state and role vocabularies exactly as the backend defines them', () => {
    const states: ManagedUserState[] = [
      'email_verification_required',
      'password_setup_required',
      'ready',
      'blocked',
    ]
    const roles: AppRole[] = ['owner', 'user']
    expect(states).toHaveLength(4)
    expect(roles).toHaveLength(2)
  })
})
