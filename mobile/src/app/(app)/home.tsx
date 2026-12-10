// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /home — the Home tab (§37): the dashboard workspace — the five
 * independently loaded sections over the shared core dashboard contracts
 * (summary / business_activity / payment_overview / stock /
 * recent_activity), the period selector (This Month / Financial Year), the
 * permanent-card-geometry discipline (§47) and the native
 * visibility-deferred section loading. The composition lives in
 * features/dashboard/DashboardScreen; this route stays the thin shell
 * binding.
 */
import { DashboardScreen } from '@/features/dashboard/DashboardScreen'

export default function HomeScreen() {
  return <DashboardScreen />
}
