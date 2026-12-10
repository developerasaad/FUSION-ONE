// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /analytics — the Analytics workspace surface (the pushed route reached
 * from More → Analytics): the five-tab workspace over the Go analytics
 * endpoints, with the ONE shared period filter, the per-tab export action
 * and the explicit historical-FY context. The screen composition lives in
 * features/analytics (the workspace + its tab surfaces).
 */
import { AnalyticsScreen } from '@/features/analytics/AnalyticsScreen'

export default function AnalyticsRoute() {
  return <AnalyticsScreen />
}
