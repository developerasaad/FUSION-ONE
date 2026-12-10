// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The root route: the STARTUP GATE + access-state router (unified-application
 * §33, hardened by the native startup-defect correction). The mobile mirror
 * of the web's RouteByState with the native-specific contract:
 *
 *   1. DETERMINISTIC SPLASH: the native splash stays until THIS gate first
 *      renders a real surface (the root layout calls
 *      SplashScreen.preventAutoHideAsync; this component dismisses it on
 *      first mount). The app never shows a dead window: the very first
 *      frame under the splash is one of the real startup surfaces.
 *   2. NO NULL RENDER: while the mandatory session probe resolves, the
 *      StartupPending surface renders (the pure-white continuation of the
 *      splash with the original logo and a plain indicator — the bounded
 *      wait is honest, not decorative).
 *   3. RECOVERABLE FAILURES: a probe that fails on the transport path
 *      (unreachable backend, offline device, timeout) leaves the session
 *      INDETERMINATE — not unauthenticated — so the gate renders the
 *      StartupFailure surface (canonical copy, Try Again, Go to Sign In)
 *      instead of a login form that cannot know the session state. An
 *      unavailable backend can never strand the application — and a
 *      transient refetch failure never evicts an ALREADY resolved
 *      session (the error surface applies only when no session exists).
 *   4. TERMINAL MISCONFIGURATION: a build with a missing/invalid server
 *      address renders the configuration screen (the core's loud
 *      validation surfaced honestly — never a wrong-origin request, never
 *      a dead splash).
 *   5. DECIDED STATES: every decided state routes to the ONE destination
 *      from the shared core table — UNAUTHENTICATED to login, an
 *      authorized user missing their display_name to profile completion
 *      (the post-auth gate precedes the store wizard and every
 *      application route), READY to home, OWNER_SETUP_REQUIRED to store
 *      setup.
 */
import { useEffect } from 'react'
import { Redirect, useRouter } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'

import { useAccessRoute } from '@/platform/access'
import { useSession } from '@/platform/session'
import { apiConfigurationError } from '@/platform/api/config'
import { StartupFailure, StartupMisconfigured, StartupPending } from '@/features/startup/StartupSurfaces'

export default function IndexRoute() {
  const router = useRouter()
  const { destination, state } = useAccessRoute()
  const { probeError, isLoading, refreshAccess } = useSession()

  // Dismiss the native splash on the first REAL frame (the root layout
  // prevented the auto-hide; this gate always renders one of the startup
  // surfaces or the redirect — never a null render, so the dismissal is
  // deterministic and the user never sees a dead window).
  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => {
      // Already hidden or the web target (no native splash) — fine.
    })
  }, [])

  // A build-time configuration failure is terminal: surface it plainly.
  const configurationError = apiConfigurationError()
  if (configurationError != null) {
    return <StartupMisconfigured message={configurationError} />
  }

  // A probe TRANSPORT failure with NO resolved session is INDETERMINATE:
  // the server was never reached, so "unauthenticated" is a guess — the
  // recoverable error surface renders instead of a login form that
  // cannot know the session state. (A failure alongside a RESOLVED
  // session is a transient refetch error: the user keeps working, the
  // coalesced 401-recheck owns the mid-session expiry path.)
  if (probeError != null && state === 'UNAUTHENTICATED') {
    return (
      <StartupFailure
        message={probeError}
        isRetrying={isLoading}
        onRetry={() => void refreshAccess()}
        onGoToSignIn={() => router.replace('/login')}
      />
    )
  }

  // LOADING: nothing is decided yet — the real pending surface renders
  // (never a null render, never a reroute on LOADING: the gate contract in
  // platform/access.ts).
  if (destination == null) {
    return <StartupPending />
  }
  return <Redirect href={destination} />
}
