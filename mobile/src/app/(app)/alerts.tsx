// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /alerts — the Alerts destination of the AppHeader control (§40): the
 * grouped, server-prepared operational alert surface (summary, severity
 * presentation, groups, the per-group items and the notification actions).
 * The screen implementation lives in the alerts feature
 * (features/alerts/AlertsScreen.tsx); this route module is the
 * URL-addressable shell entry.
 */
import { AlertsScreen } from '@/features/alerts/AlertsScreen'

export default function AlertsRoute() {
  return <AlertsScreen />
}
