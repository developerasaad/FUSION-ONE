// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The root route: the access-state router (unified-application §33) — the
 * mobile mirror of the web's RouteByState. The mandatory session and
 * access state is resolved BEFORE any surface mounts: LOADING renders
 * nothing (no flash of the wrong page), and every decided state routes to
 * the ONE destination from the shared core table — UNAUTHENTICATED to
 * login, an authorized user missing their display_name to profile
 * completion (the post-auth gate precedes the store wizard and every
 * application route), READY to home, OWNER_SETUP_REQUIRED to store setup.
 */
import { Redirect } from 'expo-router'

import { useAccessRoute } from '@/platform/access'

export default function IndexRoute() {
  const { destination } = useAccessRoute()

  // LOADING: nothing is decided yet — never reroute on it (the gate
  // contract in platform/access.ts).
  if (destination == null) return null
  return <Redirect href={destination} />
}
