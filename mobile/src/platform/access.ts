// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * THE mobile access-route binding (unified-application §33) — the ONE guard
 * seam every pre-app and protected surface consults. The mobile mirror of
 * the web target's guards.tsx, expressed ONCE over:
 *
 *   - the shared core destination table (accessDestinationFor — the pure
 *     RouteByState/destinationFor semantics, CI-tested in packages/core),
 *   - the ONE session provider (platform/session — no second
 *     authentication provider exists, and no surface re-implements access
 *     resolution).
 *
 * THE GATE CONTRACT every consuming surface obeys (the discipline the
 * interrupted first attempt violated):
 *   1. ALL hooks run unconditionally BEFORE any early return — a gate
 *      return is an ordinary conditional return, never a hook-order
 *      hazard: useSafeAreaInsets/useSegments/useState and this hook all
 *      execute first, whatever the access state becomes mid-flight.
 *   2. LOADING never reroutes: the single session resolution must settle
 *      first (no flash of the wrong surface, no loop, no duplicate
 *      requests — the 401-recheck stays coalesced in the provider).
 *   3. A surface that OWNS a state renders it: the protected (app) group
 *      owns READY + profileComplete; the auth group owns UNAUTHENTICATED;
 *      the store wizard owns OWNER_SETUP_REQUIRED + profileComplete (and,
 *      per the mobile §34 routing instruction, UNAUTHENTICATED).
 *   4. Every other state renders <Redirect href={destination} /> — the
 *      destination table is the single authority, so the post-auth
 *      profile-completion gate precedes the store wizard exactly as on
 *      the web, and an EXPIRED/REVOKED session lands at /login from
 *      wherever it died (the provider re-resolves access on any 401; this
 *      seam routes the outcome; the group unmounts, which also destroys
 *      the protected navigator state).
 */
import { accessDestinationFor, isAuthorizedAccessState, type AccessState } from '@fusion-one/core'

import { useSession } from './session'

/** One access-route destination (null = undecided/stay). */
export type AccessRoute = '/login' | '/profile-setup' | '/setup-store' | '/home' | null

/** The one access-route resolution every gated surface performs. */
export function useAccessRoute(): {
  state: AccessState
  profileComplete: boolean
  /** True for READY and OWNER_SETUP_REQUIRED — the profile gate applies. */
  authorized: boolean
  /**
   * The destination a non-owning state routes to (null only for LOADING —
   * never reroute on it; the surface renders its own placeholder).
   */
  destination: AccessRoute
} {
  const { state, profileComplete } = useSession()
  return {
    state,
    profileComplete,
    authorized: isAuthorizedAccessState(state),
    destination: accessDestinationFor(state, profileComplete),
  }
}

export { isAuthorizedAccessState }
