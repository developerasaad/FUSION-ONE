// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * dashboard/api.ts — the five independently bounded dashboard section
 * reads (MOBILE PLATFORM BINDING).
 *
 * `GET /api/dashboard?section=…` serves five sections (summary,
 * business_activity, payment_overview, stock, recent_activity); every
 * response carries the backend's authoritative context (resolved FY echo,
 * business date, resolved period, read-only mode, snapshot timestamp) and
 * presentation-ready financial data — this target renders, it never
 * computes financial figures. The section wire types, the endpoint identity
 * + path builder, the cache key family (['analytics','dashboard',…] — the
 * centralized business-mutation invalidation family keeps them fresh) and
 * the section-state vocabulary live in @fusion-one/core and are shared with
 * the web target; the hooks below are the Expo application's TanStack
 * bindings only.
 *
 * FRESHNESS (the mobile policy, mirroring the web's deliberate policy minus
 * its window-focus vocabulary): a visible section refetches when its data
 * has gone stale after a remount or a business-mutation invalidation; the
 * pull-to-refresh control invalidates the whole ['analytics'] family. No
 * polling.
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  dashboardKeys,
  dashboardSectionPath,
  type BusinessActivityView,
  type DashboardBusinessActivity,
  type DashboardPaymentOverview,
  type DashboardPeriod,
  type DashboardRecentActivity,
  type DashboardStockOverview,
  type DashboardSummary,
  type PaymentOverviewKind,
  type SectionOptions,
} from '@fusion-one/core'

// The ONE section-state derivation (deferred / loading / refreshing /
// refreshFailed / error) is the core's — re-exported so the section
// components import the shared vocabulary from their feature module.
export { sectionStates, type SectionStates, type SectionStateQuery } from '@fusion-one/core'

/** The summary section — the four headline cards. Loaded immediately (the
 *  entry surface; the rest of the dashboard defers until in view). */
export function useDashboardSummary(
  fy: string | null,
  period: DashboardPeriod,
  options?: SectionOptions,
) {
  return useQuery<DashboardSummary>({
    queryKey: dashboardKeys.summary(fy, period),
    queryFn: ({ signal }) =>
      apiFetch<DashboardSummary>(dashboardSectionPath('summary', { fy, period }), { signal }),
    enabled: options?.enabled,
  })
}

/** The business-activity graph section — only the selected view's series
 *  are computed and requested. Enabled when the card approaches view. */
export function useDashboardBusinessActivity(
  fy: string | null,
  period: DashboardPeriod,
  view: BusinessActivityView,
  options?: SectionOptions,
) {
  return useQuery<DashboardBusinessActivity>({
    queryKey: dashboardKeys.businessActivity(fy, period, view),
    queryFn: ({ signal }) =>
      apiFetch<DashboardBusinessActivity>(
        dashboardSectionPath('business_activity', { fy, period, view }),
        { signal },
      ),
    enabled: options?.enabled,
  })
}

/** The payment-overview settlement section — the selected kind only. */
export function useDashboardPaymentOverview(
  fy: string | null,
  period: DashboardPeriod,
  kind: PaymentOverviewKind,
  options?: SectionOptions,
) {
  return useQuery<DashboardPaymentOverview>({
    queryKey: dashboardKeys.paymentOverview(fy, period, kind),
    queryFn: ({ signal }) =>
      apiFetch<DashboardPaymentOverview>(
        dashboardSectionPath('payment_overview', { fy, period, kind }),
        { signal },
      ),
    enabled: options?.enabled,
  })
}

/** The stock overview section (FY context only). */
export function useDashboardStock(fy: string | null, options?: SectionOptions) {
  return useQuery<DashboardStockOverview>({
    queryKey: dashboardKeys.stock(fy),
    queryFn: ({ signal }) =>
      apiFetch<DashboardStockOverview>(dashboardSectionPath('stock', { fy }), { signal }),
    enabled: options?.enabled,
  })
}

/** The recent-activity preview (FY context only, max five records). */
export function useDashboardRecentActivity(fy: string | null, options?: SectionOptions) {
  return useQuery<DashboardRecentActivity>({
    queryKey: dashboardKeys.recentActivity(fy),
    queryFn: ({ signal }) =>
      apiFetch<DashboardRecentActivity>(dashboardSectionPath('recent_activity', { fy }), { signal }),
    enabled: options?.enabled,
  })
}
