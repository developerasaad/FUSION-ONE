// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Dashboard section reads — the progressive load architecture (WEB
 * PLATFORM BINDING).
 *
 * `GET /api/dashboard?section=…` serves five independently bounded sections
 * (summary, business_activity, payment_overview, stock, recent_activity).
 * Every response carries the backend's authoritative context (resolved FY
 * echo, business date, resolved period, read-only mode, snapshot
 * timestamp) and presentation-ready financial data: the frontend renders,
 * it never computes financial figures. `fy` is null for normal operation
 * (the backend resolves the open year) or an explicit closed-fy id for
 * historical browse; `period` is the selected intent ("month" | "fy") that
 * the BACKEND resolves (the frontend never computes FY boundaries or
 * business-date cutoffs).
 *
 * Every query lives under the semantic ['analytics', 'dashboard', …] key
 * family so the centralized business-mutation invalidation family keeps
 * them fresh (hidden sections refresh only when they become relevant
 * again — TanStack marks them stale, never fetches unobserved queries).
 * The deliberate dashboard freshness policy: window focus and reconnect
 * refetch visible sections; no polling.
 *
 * Unified application milestone 2 (batch 5a): the section wire types, the
 * endpoint identity + path builder, the cache key family and the section
 * option vocabulary live in @fusion-one/core (domains/dashboard). This
 * module re-exports them so existing web consumer paths stay stable
 * during the staged consumer migration; the hooks below are the web
 * query bindings only.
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

// Stable re-exports (canonical definitions live in @fusion-one/core):
export { dashboardKeys } from '@fusion-one/core'
export type {
  ActivitySeries,
  BusinessActivityView,
  DashboardActivityRecord,
  DashboardBusinessActivity,
  DashboardPaymentOverview,
  DashboardPeriod,
  DashboardPeriodInfo,
  DashboardPosition,
  DashboardRecentActivity,
  DashboardSectionContext,
  DashboardStockOverview,
  DashboardSummary,
  PaymentOverviewCounts,
  PaymentOverviewKind,
  SectionOptions,
} from '@fusion-one/core'

// ── Freshness policy ─────────────────────────────────────────────────────────

/**
 * The dashboard's deliberate freshness policy (§ freshness): a visible
 * section refetches on window focus / reconnect when its data has gone
 * stale (the global defaults disable both); mutations invalidate through
 * the ['analytics'] root. No polling.
 */
const DASHBOARD_FRESHNESS = {
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const

// ── The section hooks ────────────────────────────────────────────────────────

/** The summary section — the four headline cards. Loaded immediately
 *  (page shell + summary are the entry surface). */
export function useDashboardSummary(fy: string | null, period: DashboardPeriod, options?: SectionOptions) {
  return useQuery<DashboardSummary>({
    queryKey: dashboardKeys.summary(fy, period),
    queryFn: ({ signal }) =>
      apiFetch<DashboardSummary>(dashboardSectionPath('summary', { fy, period }), { signal }),
    ...DASHBOARD_FRESHNESS,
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
    ...DASHBOARD_FRESHNESS,
    enabled: options?.enabled,
  })
}

/** The payment-overview ring section — the selected kind only. */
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
    ...DASHBOARD_FRESHNESS,
    enabled: options?.enabled,
  })
}

/** The stock overview section (FY context only). */
export function useDashboardStock(fy: string | null, options?: SectionOptions) {
  return useQuery<DashboardStockOverview>({
    queryKey: dashboardKeys.stock(fy),
    queryFn: ({ signal }) => apiFetch<DashboardStockOverview>(dashboardSectionPath('stock', { fy }), { signal }),
    ...DASHBOARD_FRESHNESS,
    enabled: options?.enabled,
  })
}

/** The recent-activity preview (FY context only, max five records). */
export function useDashboardRecentActivity(fy: string | null, options?: SectionOptions) {
  return useQuery<DashboardRecentActivity>({
    queryKey: dashboardKeys.recentActivity(fy),
    queryFn: ({ signal }) =>
      apiFetch<DashboardRecentActivity>(dashboardSectionPath('recent_activity', { fy }), { signal }),
    ...DASHBOARD_FRESHNESS,
    enabled: options?.enabled,
  })
}
