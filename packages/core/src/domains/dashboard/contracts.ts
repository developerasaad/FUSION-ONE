// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — dashboard domain contracts (shared core).
 *
 * The canonical wire types, endpoint identity, path builder and cache
 * key family of the dashboard — the progressive-load section reads over
 * `GET /api/dashboard?section=…`: five independently bounded sections
 * (summary, business_activity, payment_overview, stock, recent_activity).
 * Every response carries the backend's authoritative context (resolved
 * FY echo, business date, resolved period, read-only mode, snapshot
 * timestamp) and presentation-ready financial data: every target renders,
 * it never computes financial figures. `fy` is null for normal operation
 * (the backend resolves the open year) or an explicit closed-fy id for
 * historical browse; `period` is the selected intent ("month" | "fy")
 * that the BACKEND resolves (no target ever computes FY boundaries or
 * business-date cutoffs).
 *
 * The cache identities live under the semantic ['analytics', 'dashboard',
 * …] key family (under the canonical ANALYTICS_KEY root) so the
 * centralized business-mutation invalidation family keeps them fresh
 * (hidden sections refresh only when they become relevant again).
 *
 * Moved here from web/src/features/dashboard/api.ts (unified application
 * milestone 2, batch 5a). Web re-exports keep existing consumer paths
 * stable during the staged migration; the web module keeps only the
 * TanStack hooks, the apiFetch bindings and the web freshness policy
 * (focus/reconnect refetch, no polling).
 */

import type { FYContext } from '../../query/pagination'

// ── Wire types (backend-authoritative) ───────────────────────────────────────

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

/** The period intent the application selects (the backend resolves it). */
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

// ── The section option vocabulary ───────────────────────────────────────────

/** Extra options for a section hook (the visibility-gating vocabulary —
 *  `enabled` drives the progressive, viewport-gated loading). */
export interface SectionOptions {
  enabled?: boolean
}

// ── Endpoint identity + path builder ────────────────────────────────────────

/** GET — the one dashboard endpoint; the `section` parameter selects the
 *  independently bounded read. */
export const DASHBOARD_PATH = '/api/dashboard'

/** The five independently bounded dashboard sections (the `section` wire
 *  parameter's vocabulary). */
export type DashboardSection =
  | 'summary'
  | 'business_activity'
  | 'payment_overview'
  | 'stock'
  | 'recent_activity'

/**
 * Build one dashboard section request URL — the ONE canonical
 * query-string construction. Parameter order is part of the contract:
 * `section` first, then the request scope in the source's order (fy,
 * period, view/kind); a null OR empty-string value is omitted (the
 * backend resolves the open year when `fy` is absent).
 */
export function dashboardSectionPath(
  section: DashboardSection,
  params: Readonly<Record<string, string | null>>,
): string {
  const search = new URLSearchParams()
  search.set('section', section)
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== '') search.set(key, value)
  }
  return `${DASHBOARD_PATH}?${search.toString()}`
}
