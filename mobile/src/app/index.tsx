// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The root route: the access-state router. The mandatory session and
 * access state is resolved BEFORE any protected workspace mounts
 * (unified-application §33) — LOADING shows the splash surface,
 * UNAUTHENTICATED goes to login, OWNER_SETUP_REQUIRED goes to store setup,
 * READY mounts the application shell.
 */
import { Redirect } from 'expo-router'

import { useSession } from '@/platform/session'

export default function IndexRoute() {
  const { state } = useSession()
  if (state === 'LOADING') return null
  if (state === 'UNAUTHENTICATED') return <Redirect href="/login" />
  if (state === 'OWNER_SETUP_REQUIRED') return <Redirect href="/setup-store" />
  return <Redirect href="/home" />
}
