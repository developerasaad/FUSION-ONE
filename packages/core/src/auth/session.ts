// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — the canonical session-lifecycle seam (shared core).
 *
 * THE application-access model every FUSION ONE target shares: the wire
 * contract of GET /api/auth/session, the derived session principal, the
 * four-state access machine (LOADING / UNAUTHENTICATED /
 * OWNER_SETUP_REQUIRED / READY), the profile-completeness derivation and
 * the 401-recheck coalescing policy. The Go server owns the session
 * (opaque cookie, server-side, live validation on every request): each
 * target resolves it once on mount through GET /api/auth/session,
 * re-resolves on focus/refetch triggers, and re-resolves IMMEDIATELY when
 * any API call answers 401 (the session-expired notification — the event
 * name and the 401 policy live in api/http.ts). Application access is
 * then resolved from the session principal itself (role; active status is
 * implicit — the server only returns a principal for a live, active,
 * app-authorized session) and, for the owner, the store-onboarding flag
 * that rides the same response (`setup.storeComplete`).
 *
 * This module also carries the full AUTH WIRE SURFACE: every auth
 * endpoint identity (login, OTP verify/resend, the preauth resume read,
 * forgot/reset password, account setup, recent-verification, the
 * sessions list and the per-session revoke, the contacts read, email
 * replacement, the profile self-update, logout/logout-all) and the wire
 * body types of the authentication flows (the backend account-state
 * vocabulary, the login stage answers, the preauth resume state, the
 * listed session, the caller's contact state).
 *
 * The seam is PURE: no React, no fetch, no window, no DOM, no timers.
 * Each application target binds it to its own transport and event
 * mechanics (web: the TanStack query + window CustomEvents; the Expo
 * target of milestone 3: its query and shell-event bindings) and
 * DELEGATES every classification decision to this module.
 *
 * Moved here from web/src/components/providers/SessionProvider.tsx (the
 * state machine, the principal/profile derivations, the recheck gate,
 * the session/logout-all identities) and web/src/features/auth/api.ts
 * (the flow wire types and the remaining endpoint identities) — unified
 * application milestone 2, batch 5a. Web re-exports keep existing
 * consumer paths stable during the staged migration; the web modules
 * keep only their React/transport bindings.
 */

// ── Wire types: the session principal ──────────────────────────────────────

/** Raw auth identity (the Go session principal). */
export interface SessionUser {
  id: string
  email: string
}

/** The application role — the ONLY role field (owner | user). */
export type AppUserType = 'owner' | 'user'

/** A verified, provisioned FUSION ONE application user. */
export interface AppUser {
  id: string
  email: string
  userType: AppUserType
  /** Personal display name (null = profile not completed yet). */
  displayName: string | null
}

/**
 * GET /api/auth/session — the live principal + the minimal setup/access
 * state the application needs for routing (the owner's store-onboarding
 * flag). The backend is authoritative; no target probes /api/store as a
 * startup gate.
 */
export interface SessionResponse {
  user: {
    id: string
    email: string
    displayName: string | null
    role: AppUserType | string | null
  }
  session: { expiresAt: string }
  setup: { storeComplete: boolean }
}

/**
 * The resolved session principal (null when unauthenticated). storeComplete
 * carries the owner's store-onboarding state straight from the session
 * response (always true for staff — they can only exist post-setup).
 */
export interface ResolvedSession {
  id: string
  email: string
  displayName: string | null
  userType: AppUserType
  storeComplete: boolean
}

/**
 * The freshly issued principal a login/OTP verify answer carries — the
 * handover shape the login page publishes so routing resolves without
 * waiting for the session refetch.
 */
export interface SessionPrincipal {
  id: string
  email: string
  displayName: string | null
  role: string
}

// ── The access state machine ────────────────────────────────────────────────

/**
 * The application access state — one explicit state machine instead of
 * role/onboarding conditions scattered across components.
 *
 *   LOADING                — session / store resolution in flight
 *   UNAUTHENTICATED        — no valid server session (the Go API's live
 *                            session check: revoked, expired, disabled, or
 *                            never signed in — all resolve here)
 *   OWNER_SETUP_REQUIRED   — the single owner whose store is not configured
 *                            (onboarding is STORE-level, owner-only)
 *   READY                  — owner or user with full shared-data access
 *
 * Blocked and no-access accounts cannot hold a server session (blocking
 * revokes every session live; the login endpoint answers
 * ACCOUNT_BLOCKED / APP_ACCESS_REQUIRED and the login page routes to the
 * terminal pages directly), so they are deliberately NOT states in this
 * machine.
 *
 * There is deliberately NO setup state here. Invitation and
 * password-recovery authentication is a SEPARATE lifecycle owned entirely
 * by /account-setup and the preauth endpoints — it never appears as an
 * application session, so the access machine never classifies it.
 */
export type AccessState = 'LOADING' | 'UNAUTHENTICATED' | 'OWNER_SETUP_REQUIRED' | 'READY'

/** The machine's inputs — the query/override coordinates a target binds. */
export interface ResolveAccessStateInput {
  /** True while the session resolution is in flight with no answer yet. */
  isLoading: boolean
  /**
   * The effective principal: the login-page handover while the live check
   * is in flight, else the resolved query data (null = the server's 401
   * answer, undefined = not resolved yet).
   */
  resolved: ResolvedSession | null | undefined
  /** True while a login-page handover override is active. */
  hasIdentityOverride: boolean
  /** True when the session resolution already holds data (even null — the settled 401 answer). */
  hasResolvedData: boolean
}

/**
 * THE pure access-state machine — the one classification every target
 * routes by. LOADING only for the INITIAL resolution (in flight, no
 * handover override, no resolved data — never on a background refetch of
 * already-resolved data); a login handover routes by its own principal
 * while the live check re-resolves; UNAUTHENTICATED for every unresolved
 * or server-answered-401 state; READY for staff (never gated by setup)
 * and for owners whose store onboarding is complete.
 */
export function resolveAccessState(input: ResolveAccessStateInput): AccessState {
  if (input.isLoading && !input.hasIdentityOverride && !input.hasResolvedData) {
    return 'LOADING'
  }
  if (!input.resolved) return 'UNAUTHENTICATED'
  if (input.resolved.userType === 'user') return 'READY'
  // owner: store-onboarding flag from the session response (owner-only;
  // users are never gated).
  if (!input.resolved.storeComplete) return 'OWNER_SETUP_REQUIRED'
  return 'READY'
}

// ── The access-route mapping (the guards' single destination authority) ──────

/**
 * An AUTHORIZED application user: READY (user or owner with store), or the
 * owner whose store setup is still pending. Both may (must) complete their
 * personal profile first — the profile gate precedes store onboarding.
 * (The web guards' isAuthorized, expressed once for every target.)
 */
export function isAuthorizedAccessState(state: AccessState): boolean {
  return state === 'READY' || state === 'OWNER_SETUP_REQUIRED'
}

/**
 * THE pure access-route mapping — the one destination table every
 * application target routes protected/pre-app surfaces by (the web
 * guards' RouteByState + destinationFor semantics, expressed once so no
 * target re-implements the ordering):
 *
 *   LOADING                → null (stay: nothing is decided yet — no flash)
 *   UNAUTHENTICATED        → '/login'
 *   authorized + !profileComplete → '/profile-setup' (the POST-AUTH gate:
 *                          personal profile completion precedes EVERY other
 *                          destination, the store wizard included)
 *   READY                  → '/home'
 *   OWNER_SETUP_REQUIRED   → '/setup-store'
 *
 * Callers that render their own surface for a given state (the protected
 * group on READY + profileComplete, the auth group on UNAUTHENTICATED)
 * decide "stay" themselves and consult this table only for the states that
 * must route AWAY — so the table stays the single authority for every
 * destination while each surface owns its own stay condition.
 */
export function accessDestinationFor(
  state: AccessState,
  profileComplete: boolean,
): '/login' | '/profile-setup' | '/setup-store' | '/home' | null {
  if (state === 'LOADING') return null
  if (state === 'UNAUTHENTICATED') return '/login'
  // Profile completion precedes every other authorized destination (the
  // documented gate order: login → profile completion → store onboarding
  // → application).
  if (isAuthorizedAccessState(state) && !profileComplete) return '/profile-setup'
  if (state === 'READY') return '/home'
  return '/setup-store'
}

// ── Pure principal derivations ───────────────────────────────────────────────

/**
 * Derive the session principal from the GET /api/auth/session body — the
 * ONE canonical derivation, so no application target re-implements it.
 * FAIL CLOSED: a role outside 'owner' | 'user' resolves to null (the
 * server only returns a principal for a live, active, app-authorized
 * session — anything else is not an application user).
 */
export function sessionFromBody(body: SessionResponse): ResolvedSession | null {
  const role = body.user.role
  if (role !== 'owner' && role !== 'user') return null // fail closed
  // The owner's store-onboarding flag rides the session response — no
  // separate /api/store startup probe. Staff are always complete.
  const storeComplete = role === 'user' ? true : (body.setup?.storeComplete ?? false)
  return {
    id: body.user.id,
    email: body.user.email,
    displayName: body.user.displayName,
    userType: role,
    storeComplete,
  }
}

/**
 * Profile completeness is DERIVED from the already-resolved principal —
 * the display_name field itself is the single source of truth (there is
 * deliberately no profile_completed flag anywhere): present and
 * non-blank. Meaningful only for an authorized user; every other access
 * state routes to its own page long before the profile gate applies.
 */
export function profileCompleteFromPrincipal(resolved: ResolvedSession | null | undefined): boolean {
  return resolved != null && resolved.displayName != null && resolved.displayName.trim().length > 0
}

/**
 * Validate a freshly issued login principal and shape it into the
 * resolved-session handover — the pure guard the session-established
 * publication delegates to. FAIL CLOSED: a role outside 'owner' | 'user'
 * is not an application principal and never publishes. The handover
 * carries NO store-onboarding fact, so storeComplete reads false rather
 * than fabricating completeness: the server's live session check is the
 * authority the moment it settles (an owner handover therefore routes
 * through OWNER_SETUP_REQUIRED exactly until the recheck confirms the
 * store row — never a fabricated READY).
 */
export function validateEstablishedPrincipal(principal: SessionPrincipal): ResolvedSession | null {
  if (principal.role !== 'owner' && principal.role !== 'user') return null
  return {
    id: principal.id,
    email: principal.email,
    displayName: principal.displayName,
    userType: principal.role,
    storeComplete: false,
  }
}

// ── The 401-recheck coalescing gate ──────────────────────────────────────────

/**
 * The single-in-flight recheck gate: a 401 from ANY application endpoint
 * re-resolves the session (the server revoked it mid-flight — logout
 * elsewhere, block, expiry), and N CONCURRENT 401s (a shell that fires
 * several queries at once) collapse to ONE session recheck — without
 * this, every 401 would dispatch a separate re-resolve, each
 * invalidating the session query and re-rendering the tree. The gate
 * RESETS when the recheck settles, so a later 401 (a genuinely new
 * expiry) can trigger a fresh recheck. A pure closure: no timers, no
 * events — the target's recheck effect drives it.
 */
export interface SessionRecheckGate {
  /** True when no recheck is in flight (a new 401 may start one). */
  shouldStart(): boolean
  /** Mark the recheck as started — blocks further starts until settled. */
  started(): void
  /** Mark the recheck as settled — re-arms the gate for a later 401. */
  settled(): void
}

/**
 * Create the session-recheck gate — the ONE canonical coalescing policy,
 * so no application target re-implements the single-in-flight flag.
 */
export function createSessionRecheckGate(): SessionRecheckGate {
  let inFlight = false
  return {
    shouldStart() {
      return !inFlight
    },
    started() {
      inFlight = true
    },
    settled() {
      inFlight = false
    },
  }
}

// ── The cache identity ──────────────────────────────────────────────────────

/** The session-resolution query's canonical key family. */
export const SESSION_QUERY_KEY = ['auth-session'] as const

// ── Wire types: the authentication flows ────────────────────────────────────

/** The backend-derived account access state (account_state.go). */
export type AccountAccessState =
  | 'email_verification_required'
  | 'password_setup_required'
  | 'app_access_required'
  | 'ready'
  | 'blocked'

/** Stage-1 login answer: the MFA challenge to complete (never a session). */
export interface LoginMfaResponse {
  mfaRequired: true
  /** Masked email destination the code went to. */
  destinationMask: string
  /** RFC3339 — when the active OTP challenge expires. */
  challengeExpiresAt: string
  /** RFC3339 — when the whole preauth transaction expires. */
  transactionExpiresAt: string
  /** RFC3339 — when the next resend is allowed (absent = now). */
  resendAvailableAt?: string
}

/** Stage-1 login answer for an incomplete account: onboarding routing. */
export interface LoginOnboardingResponse {
  mfaRequired: false
  onboarding: {
    state: AccountAccessState
    nextStep: string
  }
}

export type LoginStageResponse = LoginMfaResponse | LoginOnboardingResponse

/** The safe preauth resume state (GET /api/auth/preauth). */
export interface PreauthStatus {
  purpose: 'login_mfa' | 'password_reset' | 'onboarding' | 'email_change' | 'step_up'
  stage: 'start' | 'otp'
  destinationMask?: string
  challengeExpiresAt?: string
  transactionExpiresAt: string
  resendAvailableAt?: string
  nextStep: 'verify_email' | 'create_password' | 'no_access' | 'complete' | ''
}

/** One listed session (GET /api/auth/sessions). */
export interface SessionView {
  id: string
  createdAt: string
  lastSeenAt: string | null
  ip: string | null
  userAgent: string | null
  /** How the session was authenticated (every live session carries MFA
   *  provenance; the nullable type mirrors the API contract). */
  authMethod: 'password_mfa' | null
  /** The transport the session's MFA rode — email for every live session. */
  mfaChannel: 'email' | null
  current: boolean
}

/** The caller's own contact + verification state (Profile account card). */
export interface ContactState {
  email: string
  emailVerified: boolean
  /** Ordinary optional profile text — never a verification surface. */
  phoneNumber: string | null
  /** Whether the session's proof of identity is fresh (sensitive
   *  operations proceed without an extra identity verification). */
  verificationFresh: boolean
  verificationWindowEndsAt?: string
}

// ── Endpoint identities ──────────────────────────────────────────────────────

/** GET — the live session principal + the owner's store-onboarding flag. */
export const SESSION_PATH = '/api/auth/session'

/**
 * POST — the terminal pages' best-effort cookie teardown (blocked and
 * no-access accounts cannot hold a session; routing to /login is correct
 * either way).
 */
export const LOGOUT_PATH = '/api/auth/logout'

/**
 * POST — sign out of EVERY device (the product contract: one operator
 * account per browser, a sign-out revokes the user's other device
 * sessions too).
 */
export const LOGOUT_ALL_PATH = '/api/auth/logout-all'

/** POST — stage 1: email (the only account identity) + password → the MFA
 *  challenge (or onboarding routing). */
export const LOGIN_PATH = '/api/auth/login'

/** POST — stage 2: verify the OTP (the code alone) → the session principal. */
export const MFA_VERIFY_PATH = '/api/auth/mfa/verify'

/** POST — deliver the CURRENT code of the caller's preauth transaction to
 *  email (the only transport; a new code only when the current is unusable). */
export const MFA_SEND_PATH = '/api/auth/mfa/send'

/** GET — the safe preauth resume state (any purpose, after a refresh). */
export const PREAUTH_PATH = '/api/auth/preauth'

/** POST — forgot-password start (EMAIL identity; the answer is ALWAYS
 *  uniform {ok:true} — decoy-safe). */
export const PASSWORD_FORGOT_PATH = '/api/auth/password/forgot'

/** POST — complete the reset: code + new password (revokes ALL sessions). */
export const PASSWORD_RESET_OTP_PATH = '/api/auth/password/reset/otp'

/** POST — change the account password (fresh proof of identity + current
 *  password; revokes every OTHER session). */
export const PASSWORD_CHANGE_PATH = '/api/auth/password/change'

/** POST — account-setup start by EMAIL (the provisioned account's
 *  mandatory identity; uniform {ok:true}). */
export const ONBOARDING_START_PATH = '/api/auth/onboarding/start'

/** POST — verify the onboarding code → email ownership proven (the SAME
 *  transaction continues; nextStep becomes 'create_password'). */
export const ONBOARDING_VERIFY_PATH = '/api/auth/onboarding/verify'

/** POST — create the FIRST password (only when the trusted transaction
 *  authorizes it — preauth nextStep 'create_password'). */
export const ONBOARDING_PASSWORD_PATH = '/api/auth/onboarding/password'

/** POST — start the recent identity verification (a code to the verified
 *  email address, bound to the initiating session). */
export const IDENTITY_SEND_PATH = '/api/auth/identity/send'

/** POST — complete the identity verification: the code refreshes the
 *  CURRENT session's proof of identity; the paused operation resumes. */
export const IDENTITY_VERIFY_PATH = '/api/auth/identity/verify'

/** GET — the caller's own contact + verification state. */
export const CONTACTS_PATH = '/api/auth/contacts'

/** GET — the user's active sessions (Profile security). */
export const SESSIONS_PATH = '/api/auth/sessions'

/** DELETE — revoke one of the user's OTHER sessions (sign-out owns the
 *  current one). */
export function sessionRevokePath(sessionId: string): string {
  return `${SESSIONS_PATH}/${encodeURIComponent(sessionId)}`
}

/** POST — email change start (fresh-proof gated; the OTP goes to the NEW
 *  address — prove-before-persist). */
export const CONTACTS_EMAIL_CHANGE_PATH = '/api/auth/contacts/email/change'

/** POST — confirm the email change with the code from the NEW address
 *  (requires the authenticated session). */
export const CONTACTS_EMAIL_CONFIRM_PATH = '/api/auth/contacts/email/confirm'

/** PUT — the caller's own profile self-update (displayName and optional
 *  phoneNumber only; the server resolves the caller from the cookie). */
export const PROFILE_PATH = '/api/auth/profile'
