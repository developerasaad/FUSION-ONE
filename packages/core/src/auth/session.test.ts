// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  CONTACTS_EMAIL_CHANGE_PATH,
  CONTACTS_EMAIL_CONFIRM_PATH,
  CONTACTS_PATH,
  IDENTITY_SEND_PATH,
  IDENTITY_VERIFY_PATH,
  LOGIN_PATH,
  LOGOUT_ALL_PATH,
  LOGOUT_PATH,
  MFA_SEND_PATH,
  MFA_VERIFY_PATH,
  ONBOARDING_PASSWORD_PATH,
  ONBOARDING_START_PATH,
  ONBOARDING_VERIFY_PATH,
  PASSWORD_CHANGE_PATH,
  PASSWORD_FORGOT_PATH,
  PASSWORD_RESET_OTP_PATH,
  PREAUTH_PATH,
  PROFILE_PATH,
  SESSIONS_PATH,
  SESSION_PATH,
  SESSION_QUERY_KEY,
  accessDestinationFor,
  createSessionRecheckGate,
  isAuthorizedAccessState,
  profileCompleteFromPrincipal,
  resolveAccessState,
  sessionFromBody,
  sessionRevokePath,
  validateEstablishedPrincipal,
  type AccessState,
  type ResolvedSession,
  type SessionResponse,
} from './session'

/** The resolved principals the truth table runs on. */
const OWNER_COMPLETE: ResolvedSession = {
  id: 'u1',
  email: 'owner@example.com',
  displayName: 'Test Owner',
  userType: 'owner',
  storeComplete: true,
}
const OWNER_INCOMPLETE: ResolvedSession = { ...OWNER_COMPLETE, storeComplete: false }
const STAFF: ResolvedSession = { ...OWNER_COMPLETE, id: 'u2', userType: 'user' }

/** Shorthand for one truth-table row. */
function state(
  isLoading: boolean,
  resolved: ResolvedSession | null | undefined,
  hasIdentityOverride: boolean,
  hasResolvedData: boolean,
): AccessState {
  return resolveAccessState({ isLoading, resolved, hasIdentityOverride, hasResolvedData })
}

describe('auth session seam — endpoint identities', () => {
  it('keeps every auth endpoint identity exactly as the web literals had them', () => {
    expect(SESSION_PATH).toBe('/api/auth/session')
    expect(LOGOUT_PATH).toBe('/api/auth/logout')
    expect(LOGOUT_ALL_PATH).toBe('/api/auth/logout-all')
    expect(LOGIN_PATH).toBe('/api/auth/login')
    expect(MFA_VERIFY_PATH).toBe('/api/auth/mfa/verify')
    expect(MFA_SEND_PATH).toBe('/api/auth/mfa/send')
    expect(PREAUTH_PATH).toBe('/api/auth/preauth')
    expect(PASSWORD_FORGOT_PATH).toBe('/api/auth/password/forgot')
    expect(PASSWORD_RESET_OTP_PATH).toBe('/api/auth/password/reset/otp')
    expect(PASSWORD_CHANGE_PATH).toBe('/api/auth/password/change')
    expect(ONBOARDING_START_PATH).toBe('/api/auth/onboarding/start')
    expect(ONBOARDING_VERIFY_PATH).toBe('/api/auth/onboarding/verify')
    expect(ONBOARDING_PASSWORD_PATH).toBe('/api/auth/onboarding/password')
    expect(IDENTITY_SEND_PATH).toBe('/api/auth/identity/send')
    expect(IDENTITY_VERIFY_PATH).toBe('/api/auth/identity/verify')
    expect(CONTACTS_PATH).toBe('/api/auth/contacts')
    expect(CONTACTS_EMAIL_CHANGE_PATH).toBe('/api/auth/contacts/email/change')
    expect(CONTACTS_EMAIL_CONFIRM_PATH).toBe('/api/auth/contacts/email/confirm')
    expect(SESSIONS_PATH).toBe('/api/auth/sessions')
    expect(PROFILE_PATH).toBe('/api/auth/profile')
  })

  it('builds the per-session revoke path with the established encoding', () => {
    expect(sessionRevokePath('sess-1')).toBe('/api/auth/sessions/sess-1')
    expect(sessionRevokePath('a/b c')).toBe('/api/auth/sessions/a%2Fb%20c')
  })

  it('keeps the canonical session query key family', () => {
    expect(SESSION_QUERY_KEY).toEqual(['auth-session'])
  })
})

describe('auth session seam — the access-state truth table', () => {
  it('LOADING only while the INITIAL resolution is in flight with no override and no data', () => {
    // The real initial-load coordinate set.
    expect(state(true, undefined, false, false)).toBe('LOADING')
    // Branch precedence: the LOADING guard wins over whatever `resolved`
    // holds — the machine answers LOADING before it ever classifies.
    expect(state(true, null, false, false)).toBe('LOADING')
    expect(state(true, STAFF, false, false)).toBe('LOADING')
  })

  it('routes a login handover by its own principal while the live check re-resolves', () => {
    // A handed-over owner routes through the setup gate exactly until the
    // recheck confirms the store row (the handover carries no
    // store-onboarding fact).
    expect(state(true, OWNER_INCOMPLETE, true, false)).toBe('OWNER_SETUP_REQUIRED')
    expect(state(true, OWNER_COMPLETE, true, false)).toBe('READY')
    expect(state(true, STAFF, true, false)).toBe('READY')
    // The sign-out handover publishes a null principal — unauthenticated.
    expect(state(true, null, true, false)).toBe('UNAUTHENTICATED')
  })

  it('never re-enters LOADING once data exists (a background refetch keeps routing by it)', () => {
    expect(state(true, STAFF, false, true)).toBe('READY')
    expect(state(true, OWNER_INCOMPLETE, false, true)).toBe('OWNER_SETUP_REQUIRED')
    // A refetch after the settled 401 answer (data null) stays unauthenticated.
    expect(state(true, null, false, true)).toBe('UNAUTHENTICATED')
  })

  it('classifies the settled live check: staff never gated, owners by the store flag', () => {
    expect(state(false, STAFF, false, true)).toBe('READY')
    expect(state(false, OWNER_COMPLETE, false, true)).toBe('READY')
    expect(state(false, OWNER_INCOMPLETE, false, true)).toBe('OWNER_SETUP_REQUIRED')
    // The settled 401 answer (data null) — unauthenticated, not LOADING.
    expect(state(false, null, false, true)).toBe('UNAUTHENTICATED')
  })

  it('UNAUTHENTICATED for every unresolved coordinate set once loading ends', () => {
    expect(state(false, undefined, false, false)).toBe('UNAUTHENTICATED')
    expect(state(false, null, false, false)).toBe('UNAUTHENTICATED')
  })

  it('classifies by the effective principal even on frames where the override lingers', () => {
    // One frame after the check settles, the override may still be set
    // while the machine already sees the server's answer.
    expect(state(false, OWNER_INCOMPLETE, true, true)).toBe('OWNER_SETUP_REQUIRED')
    expect(state(false, null, true, true)).toBe('UNAUTHENTICATED')
  })
})

describe('auth session seam — the access-route destination table', () => {
  it('LOADING stays put (null): nothing is decided yet — no surface reroutes mid-resolution', () => {
    expect(accessDestinationFor('LOADING', true)).toBeNull()
    expect(accessDestinationFor('LOADING', false)).toBeNull()
  })

  it('UNAUTHENTICATED routes to /login — the deep-link gate for every protected surface', () => {
    expect(accessDestinationFor('UNAUTHENTICATED', true)).toBe('/login')
    expect(accessDestinationFor('UNAUTHENTICATED', false)).toBe('/login')
  })

  it('the POST-AUTH profile gate precedes EVERY authorized destination (store wizard included)', () => {
    // The order the mandate fixes: login → profile completion → store
    // onboarding → application. An authorized user missing their
    // display_name never reaches /home or /setup-store.
    expect(accessDestinationFor('READY', false)).toBe('/profile-setup')
    expect(accessDestinationFor('OWNER_SETUP_REQUIRED', false)).toBe('/profile-setup')
  })

  it('authorized + profileComplete routes by its access state', () => {
    expect(accessDestinationFor('READY', true)).toBe('/home')
    expect(accessDestinationFor('OWNER_SETUP_REQUIRED', true)).toBe('/setup-store')
  })

  it('isAuthorizedAccessState covers exactly READY and OWNER_SETUP_REQUIRED', () => {
    expect(isAuthorizedAccessState('READY')).toBe(true)
    expect(isAuthorizedAccessState('OWNER_SETUP_REQUIRED')).toBe(true)
    expect(isAuthorizedAccessState('LOADING')).toBe(false)
    expect(isAuthorizedAccessState('UNAUTHENTICATED')).toBe(false)
  })
})

describe('auth session seam — the principal derivation (fail closed)', () => {
  /** The canonical session body the derivations run on. */
  const body = (role: string | null | undefined, storeComplete = true): SessionResponse =>
    ({
      user: {
        id: 'u1',
        email: 'owner@example.com',
        displayName: 'Test Owner',
        role,
      },
      session: { expiresAt: '2026-12-03T00:00:00Z' },
      setup: { storeComplete },
    }) as SessionResponse

  it('derives the owner principal with the store-onboarding flag from the same response', () => {
    expect(sessionFromBody(body('owner', true))).toEqual({
      id: 'u1',
      email: 'owner@example.com',
      displayName: 'Test Owner',
      userType: 'owner',
      storeComplete: true,
    })
    expect(sessionFromBody(body('owner', false))?.storeComplete).toBe(false)
  })

  it('staff are ALWAYS store-complete (setup is owner-only and never gates staff)', () => {
    expect(sessionFromBody(body('user', false))).toEqual({
      id: 'u1',
      email: 'owner@example.com',
      displayName: 'Test Owner',
      userType: 'user',
      storeComplete: true,
    })
  })

  it('fail closes on any role outside owner|user (null, unknown, missing)', () => {
    expect(sessionFromBody(body('admin'))).toBeNull()
    expect(sessionFromBody(body(null))).toBeNull()
    expect(sessionFromBody(body(undefined))).toBeNull()
  })

  it('settles a missing setup block to storeComplete false (the defensive boundary)', () => {
    const noSetup = {
      user: body('owner').user,
      session: { expiresAt: '2026-12-03T00:00:00Z' },
    } as unknown as SessionResponse
    expect(sessionFromBody(noSetup)?.storeComplete).toBe(false)
  })
})

describe('auth session seam — the profile-completeness derivation', () => {
  it('is the display_name field itself — present and non-blank', () => {
    expect(profileCompleteFromPrincipal({ ...OWNER_COMPLETE, displayName: 'Ann' })).toBe(true)
    expect(profileCompleteFromPrincipal({ ...OWNER_COMPLETE, displayName: null })).toBe(false)
    expect(profileCompleteFromPrincipal({ ...OWNER_COMPLETE, displayName: '' })).toBe(false)
    expect(profileCompleteFromPrincipal({ ...OWNER_COMPLETE, displayName: '   ' })).toBe(false)
  })

  it('is false without a resolved principal (meaningful only for an authorized user)', () => {
    expect(profileCompleteFromPrincipal(null)).toBe(false)
    expect(profileCompleteFromPrincipal(undefined)).toBe(false)
  })
})

describe('auth session seam — the login-handover guard', () => {
  const issued = { id: 'u1', email: 'owner@example.com', displayName: 'Test Owner', role: 'owner' }

  it('validates a freshly issued principal into the resolved-session handover', () => {
    expect(validateEstablishedPrincipal(issued)).toEqual({
      id: 'u1',
      email: 'owner@example.com',
      displayName: 'Test Owner',
      userType: 'owner',
      storeComplete: false,
    })
    expect(validateEstablishedPrincipal({ ...issued, role: 'user' })?.userType).toBe('user')
  })

  it('fail closes on any role outside owner|user — such a principal never publishes', () => {
    expect(validateEstablishedPrincipal({ ...issued, role: 'admin' })).toBeNull()
    expect(validateEstablishedPrincipal({ ...issued, role: '' })).toBeNull()
  })
})

describe('auth session seam — the 401-recheck coalescing gate', () => {
  it('a burst of concurrent 401s collapses to ONE recheck', () => {
    const gate = createSessionRecheckGate()
    expect(gate.shouldStart()).toBe(true)
    // The first 401 starts the one recheck…
    gate.started()
    // …every concurrent 401 in the same burst is told a recheck is pending.
    for (let i = 0; i < 5; i++) {
      expect(gate.shouldStart()).toBe(false)
    }
  })

  it('settled() re-arms the gate so a LATER 401 (a genuinely new expiry) rechecks again', () => {
    const gate = createSessionRecheckGate()
    gate.started()
    gate.settled()
    expect(gate.shouldStart()).toBe(true)
    gate.started()
    expect(gate.shouldStart()).toBe(false)
    gate.settled()
    expect(gate.shouldStart()).toBe(true)
  })

  it('each gate instance coalesces independently (one gate per provider mount)', () => {
    const a = createSessionRecheckGate()
    const b = createSessionRecheckGate()
    a.started()
    expect(b.shouldStart()).toBe(true)
    a.settled()
    expect(a.shouldStart()).toBe(true)
  })
})
