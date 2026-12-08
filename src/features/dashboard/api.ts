// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Dashboard section reads — the progressive load architecture.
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
 */
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { FYContext } from '@/features/financial-year/api'

// ── Response contracts (backend-authoritative) ───────────────────────────────

/** The shared metadata envelope every dashboard section response carries. */
export interface DashboardSectionContext {
  fy: FYContext
  today: string
  period: DashboardPeriodInfo
  readOnly: boolean
  snapshotAt: string
}

export interface DashboardPeriodInfo {
  preset: string
  from: string
  to: string
}

/** The period intent the frontend selects (the backend resolves it). */
export type DashboardPeriod = 'month' | 'fy'

/** The business-activity view (the graph card's active tab). */
export type BusinessActivityView = 'business' | 'payments'

/** The payment-overview kind (the ring card's active selection). */
export type PaymentOverviewKind = 'sales' | 'purchases'

export interface DashboardSummary {
  fy: FYContext
  today: string
  period: DashboardPeriodInfo
  readOnly: boolean
  snapshotAt: string
  sales: {
    total: number
    phones: number
    today: number | null
  }
  purchases: {
    total: number
    phones: number
    today: number | null
  }
  receivables: DashboardPosition
  payables: DashboardPosition
}

/** One outstanding position headline. Basis "missing" reports null
 *  figures (historical evidence unavailable) — never zero-substituted. */
export interface DashboardPosition {
  amount: number | null
  documents: number | null
  basis: 'current' | 'closing' | 'synthesized' | 'missing'
}

export interface ActivitySeries {
  key: string
  label: string
  total: number
  values: number[]
}

export interface DashboardBusinessActivity {
  fy: FYContext
  today: string
  period: DashboardPeriodInfo
  readOnly: boolean
  snapshotAt: string
  view: BusinessActivityView
  granularity: 'daily' | 'monthly'
  bucketIds: string[]
  points: string[]
  series: ActivitySeries[]
}

export interface PaymentOverviewCounts {
  total: number
  paid: number
  partial: number
  unpaid: number
  zeroPayable: number
}

export interface DashboardPaymentOverview {
  fy: FYContext
  today: string
  period: DashboardPeriodInfo
  readOnly: boolean
  snapshotAt: string
  kind: PaymentOverviewKind
  basis: 'current' | 'closing' | 'synthesized' | 'missing'
  totalPayable: number | null
  paidAmount: number | null
  outstandingAmount: number | null
  paidPercentage: number | null
  invoiceCounts: PaymentOverviewCounts
  state:
    | 'empty'
    | 'no_payment_required'
    | 'unpaid'
    | 'partial'
    | 'paid'
    | 'inconsistent'
    | 'unavailable'
}

export interface DashboardStockOverview {
  fy: FYContext
  today: string
  period: DashboardPeriodInfo
  readOnly: boolean
  snapshotAt: string
  basis: 'current' | 'closing' | 'synthesized' | 'missing'
  totalUnits: number | null
  regularUnits: number | null
  tradeInUnits: number | null
  costValue: number | null
  /** Listed selling value / potential margin: current basis only — the
   *  closing snapshot carries no selling prices, so they stay null. */
  sellingValue: number | null
  potentialMargin: number | null
  regularShare: number | null
  tradeInShare: number | null
}

export interface DashboardActivityRecord {
  recordId: string
  kind: 'sale' | 'purchase' | 'payment_in' | 'payment_out'
  billNumber: string | null
  partyName: string | null
  amount: number
  date: string
  status: string | null
  devices: number | null
}

export interface DashboardRecentActivity {
  fy: FYContext
  today: string
  period: DashboardPeriodInfo
  readOnly: boolean
  snapshotAt: string
  records: DashboardActivityRecord[]
}

// ── The shared query key family ──────────────────────────────────────────────

/**
 * Cache identities include EVERY parameter that affects the response:
 * the section, the FY (null resolves the open year), the period intent
 * and the selected view/kind. Never show one year's data under another
 * selection's labels.
 */
export const dashboardKeys = {
  all: ['analytics', 'dashboard'] as const,
  summary: (fy: string | null, period: DashboardPeriod) =>
    ['analytics', 'dashboard', 'summary', fy ?? '', period] as const,
  businessActivity: (fy: string | null, period: DashboardPeriod, view: BusinessActivityView) =>
    ['analytics', 'dashboard', 'business_activity', fy ?? '', period, view] as const,
  paymentOverview: (fy: string | null, period: DashboardPeriod, kind: PaymentOverviewKind) =>
    ['analytics', 'dashboard', 'payment_overview', fy ?? '', period, kind] as const,
  stock: (fy: string | null) => ['analytics', 'dashboard', 'stock', fy ?? ''] as const,
  recentActivity: (fy: string | null) => ['analytics', 'dashboard', 'recent_activity', fy ?? ''] as const,
}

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

/** Extra options for a section hook (subset of the TanStack options —
 *  `enabled` drives the progressive visibility gating). */
export interface SectionOptions {
  enabled?: boolean
}

function dashboardUrl(section: string, params: Record<string, string | null>) {
  const search = new URLSearchParams()
  search.set('section', section)
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== '') search.set(key, value)
  }
  return `/api/dashboard?${search.toString()}`
}

// ── The section hooks ────────────────────────────────────────────────────────

/** The summary section — the four headline cards. Loaded immediately
 *  (page shell + summary are the entry surface). */
export function useDashboardSummary(fy: string | null, period: DashboardPeriod, options?: SectionOptions) {
  return useQuery<DashboardSummary>({
    queryKey: dashboardKeys.summary(fy, period),
    queryFn: ({ signal }) =>
      apiFetch<DashboardSummary>(dashboardUrl('summary', { fy, period }), { signal }),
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
      apiFetch<DashboardBusinessActivity>(dashboardUrl('business_activity', { fy, period, view }), { signal }),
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
      apiFetch<DashboardPaymentOverview>(dashboardUrl('payment_overview', { fy, period, kind }), { signal }),
    ...DASHBOARD_FRESHNESS,
    enabled: options?.enabled,
  })
}

/** The stock overview section (FY context only). */
export function useDashboardStock(fy: string | null, options?: SectionOptions) {
  return useQuery<DashboardStockOverview>({
    queryKey: dashboardKeys.stock(fy),
    queryFn: ({ signal }) => apiFetch<DashboardStockOverview>(dashboardUrl('stock', { fy }), { signal }),
    ...DASHBOARD_FRESHNESS,
    enabled: options?.enabled,
  })
}

/** The recent-activity preview (FY context only, max five records). */
export function useDashboardRecentActivity(fy: string | null, options?: SectionOptions) {
  return useQuery<DashboardRecentActivity>({
    queryKey: dashboardKeys.recentActivity(fy),
    queryFn: ({ signal }) => apiFetch<DashboardRecentActivity>(dashboardUrl('recent_activity', { fy }), { signal }),
    ...DASHBOARD_FRESHNESS,
    enabled: options?.enabled,
  })
}
