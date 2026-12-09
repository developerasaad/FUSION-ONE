// Copyright (c) 2026 developerasaad
// All rights reserved.

import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router'
import { useSession, type AccessState } from '@/components/providers/SessionProvider'
import { AppSkeleton } from '@/components/AppSkeleton'

/** A neutral, non-app full-screen surface for the pre-app redirect guards
 *  (login/setup) while the single session check resolves. Deliberately NOT
 *  the AppSkeleton chrome — those guards route AWAY from the application, so
 *  the app geometry would be the wrong context. This is a minimal neutral
 *  surface (no data, no chrome) so there is no flash of the wrong page. */
function NeutralLoader() {
  return <div className="h-[100dvh] w-full bg-slate-50" aria-busy="true" aria-label="Loading" />
}

/**
 * Route guards for the application-access state model.
 *
 * The access state (resolved once in SessionProvider from the Go server's
 * live session check) is the single source of truth — no role/onboarding
 * conditions live in individual pages. Guards only MAP states to
 * destinations:
 *
 *   LOADING                → render nothing (no flash of the wrong page)
 *   UNAUTHENTICATED        → /login?redirect=<path>
 *   OWNER_SETUP_REQUIRED   → /setup-store (owner-only wizard)
 *   READY                  → the application
 *
 * /blocked and /no-access are PUBLIC terminal pages reached directly from
 * the login flow (the server answers ACCOUNT_BLOCKED / APP_ACCESS_REQUIRED
 * at login — such accounts can never hold a session, so they are not
 * access states).
 *
 * PROFILE COMPLETION is a POST-AUTH gate (deliberately NOT a state in the
 * machine): an authorized user (READY, or the owner whose store setup is
 * still pending — personal profile completes BEFORE store onboarding)
 * whose display_name is missing is routed to /profile-setup before any
 * application route, the store wizard, or /login can render. Profile
 * completeness is derived from the session principal (display_name present
 * and non-blank) — never a stored flag.
 *
 * There is deliberately no setup state here: /account-setup owns the
 * onboarding lifecycle entirely on its own (the preauth HttpOnly cookie,
 * outside RequireAppAccess) and is never a destination of the application
 * access machine.
 */

/** Where a given access state should land (null = stay on the page). */
function destinationFor(state: AccessState): string | null {
  switch (state) {
    case 'UNAUTHENTICATED':
      return '/login'
    case 'OWNER_SETUP_REQUIRED':
      return '/setup-store'
    default:
      return null
  }
}

/**
 * An AUTHORIZED application user: READY (user or owner with store), or the
 * owner whose store setup is still pending. Both may (must) complete their
 * personal profile first — the profile gate precedes store onboarding.
 */
function isAuthorized(state: AccessState): boolean {
  return state === 'READY' || state === 'OWNER_SETUP_REQUIRED'
}

/**
 * A safe INTERNAL route for return/redirect semantics: never an external
 * URL (must start with a single '/'), never an auth/setup page (those
 * would loop or misroute). Returns null for anything unsafe — callers
 * fall back to /home.
 */
export function safeReturnTo(candidate: unknown): string | null {
  if (typeof candidate !== 'string') return null
  if (!candidate.startsWith('/') || candidate.startsWith('//')) return null
  if (candidate.includes('://') || candidate.includes('\\')) return null
  const forbidden = [
    '/profile-setup',
    '/login',
    '/account-setup',
    '/forgot-password',
    '/verify-email',
    '/no-access',
    '/blocked',
    '/setup-store',
    '/onboarding',
  ]
  if (
    forbidden.some(
      (p) => candidate === p || candidate.startsWith(p + '/') || candidate.startsWith(p + '?'),
    )
  ) {
    return null
  }
  return candidate
}

function RouteByState() {
  const { state, profileComplete } = useSession()

  if (state === 'LOADING') return <NeutralLoader />
  // An authorized user completes their profile before anything else.
  if (isAuthorized(state) && !profileComplete) {
    return <Navigate to="/profile-setup" replace />
  }
  if (state === 'READY') return <Navigate to="/home" replace />
  // destinationFor covers every remaining state; the fallback never fires.
  const to = destinationFor(state) ?? '/home'
  return <Navigate to={to} replace />
}

/** Protects every normal application route (inside the AppShell). */
export function RequireAppAccess() {
  const { state, profileComplete } = useSession()
  const location = useLocation()

  // Shell-first (mandate §23): render the stable, non-sensitive app-shell
  // geometry while the single session check resolves — no blank frame, no
  // cached protected data, just the chrome. The real route mounts the moment
  // the session settles.
  if (state === 'LOADING') return <AppSkeleton />
  if (state === 'READY') {
    if (profileComplete) return <Outlet />
    // Post-auth profile-completion gate: the application (AppShell,
    // financial-year provider, WhatsApp provider, business pages) never
    // mounts for a profile-incomplete user — no flash at any level. The
    // intended internal route is preserved for the return trip.
    return (
      <Navigate
        to="/profile-setup"
        replace
        state={{ returnTo: location.pathname + location.search }}
      />
    )
  }
  if (state === 'UNAUTHENTICATED') {
    const params = new URLSearchParams({ redirect: location.pathname })
    return <Navigate to={`/login?${params.toString()}`} replace />
  }
  // Remaining states all map to a destination; the fallback never fires.
  return <Navigate to={destinationFor(state) ?? '/home'} replace />
}

/**
 * /login — an authenticated user is routed by their access state (a READY
 * user goes to the app). Unauthenticated users see the form. An authorized
 * user whose profile is incomplete is sent to /profile-setup — carrying
 * the login page's ?redirect= target as the returnTo so the intended
 * destination survives the whole chain.
 */
export function RedirectIfAuthed() {
  const { state, profileComplete } = useSession()
  const [searchParams] = useSearchParams()

  if (state === 'LOADING') return <NeutralLoader />
  if (state === 'UNAUTHENTICATED') return <Outlet />
  if (isAuthorized(state) && !profileComplete) {
    return (
      <Navigate
        to="/profile-setup"
        replace
        state={{ returnTo: safeReturnTo(searchParams.get('redirect')) }}
      />
    )
  }
  return <RouteByState />
}

/**
 * /setup-store — the owner-only store setup wizard.
 *
 * OWNER_SETUP_REQUIRED renders the wizard — but only after the owner's
 * personal profile is complete (login → role/status → PROFILE COMPLETION →
 * store onboarding → application). A READY owner going back is sent to the
 * app; every other state is routed away — directly typing /setup-store
 * never works for them.
 */
export function RequireOwnerSetup() {
  const { state, profileComplete } = useSession()

  if (state === 'LOADING') return <NeutralLoader />
  if (state === 'OWNER_SETUP_REQUIRED' && profileComplete) return <Outlet />
  return <RouteByState />
}

/**
 * /profile-setup — personal profile completion for an authorized user
 * whose display_name is missing.
 *
 * Accessible ONLY when ALL are true: live session, role owner/user,
 * display_name missing. Everything else follows normal application
 * routing (unauthenticated → /login, profile already complete → the
 * application / store wizard). While the state is resolving, nothing
 * renders — no form flash, no app flash.
 *
 * When the profile completes ON THIS PAGE, the guard itself continues to
 * the intended destination (the returnTo captured when the gate redirected
 * here) — so the guard-driven navigation and the page's own success
 * navigation always converge on the same target (never a stateless /home
 * that would silently drop the intended route).
 */
export function RequireProfileSetup() {
  const { state, profileComplete } = useSession()
  const location = useLocation()

  if (state === 'LOADING') return <NeutralLoader />
  if (isAuthorized(state) && !profileComplete) return <Outlet />
  if (isAuthorized(state) && profileComplete) {
    return (
      <Navigate
        to={safeReturnTo((location.state as { returnTo?: unknown } | null)?.returnTo) ?? '/home'}
        replace
      />
    )
  }
  return <RouteByState />
}
