// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Dashboard data — the Go dashboard endpoint's read layer.
 *
 * `GET /api/dashboard` returns the computed metrics (today / this month
 * activity, the current stock position and outstanding balances) and the
 * latest business events, all with the server's authoritative business
 * semantics (active documents only, business dates, virtual acquisition
 * bills excluded). With no `?fy=` the backend resolves the single open year;
 * an explicit `?fy=<closed-id>` switches the dashboard to a closed
 * historical year (read-only). The backend echoes the resolved `FYContext`
 * in every response — the page uses it for the FY label + read-only mode
 * (no prior `/api/financial-years` discovery is needed).
 *
 * The public contract (DashboardData shape) is preserved; the query lives
 * under the ['analytics'] key family so every business mutation's
 * invalidation refreshes it.
 */
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { FYContext } from '@/features/financial-year/api'

// ── Types ───────────────────────────────────────────────────────────────────

export interface DashboardMetrics {
  inStockCount: number
  totalStockValue: number
  totalStockSellingValue: number
  stockPotentialMargin: number
  todaySales: number
  thisMonthSales: number
  todayPurchases: number
  thisMonthPurchases: number
  totalDuesToReceive: number
  totalPayables: number
}

/** One entry of the dashboard's Recent Activity preview. */
export interface DashboardActivity {
  kind: 'sale' | 'purchase' | 'payment_in' | 'payment_out'
  /** Document number (sales / purchases); null for payments. */
  billNumber: string | null
  /** Customer / supplier name when the transaction has one. */
  partyName: string | null
  /** Document total (sale / purchase) or the paid amount (payments). */
  amount: number
  /** Business date (YYYY-MM-DD) — the app's standard display format. */
  date: string
}

export interface DashboardData {
  metrics: DashboardMetrics
  recentActivity: DashboardActivity[]
  /** The backend's resolved-FY echo (open year when no `?fy=`; closed year
   *  when an explicit historical id was sent). Used for the FY label +
   *  read-only mode (no prior FY discovery fetch needed). */
  fy: FYContext
}

/** How many events the Recent Activity preview shows (a fixed, compact set). */
export const RECENT_ACTIVITY_LIMIT = 5

interface DashboardResponse {
  metrics: DashboardMetrics
  recentActivity: DashboardActivity[]
  fy: FYContext
}

// ── The hook ────────────────────────────────────────────────────────────────

/**
 * The dashboard's one dataset — metrics + recent activity, fetched from the
 * Go dashboard endpoint and cached under the semantic ['analytics'] key
 * family. `fy` is null for normal operation (the backend resolves the open
 * year) or an explicit closed-fy id for historical browse; the hook is
 * ALWAYS enabled (no FY discovery gate).
 */
export function useDashboardData(fy: string | null) {
  return useQuery({
    queryKey: ['analytics', 'dashboard', fy ?? ''],
    queryFn: async ({ signal }): Promise<DashboardData> => {
      const url = fy
        ? `/api/dashboard?fy=${encodeURIComponent(fy)}`
        : '/api/dashboard'
      const body = await apiFetch<DashboardResponse>(url, { signal })
      return {
        fy: body.fy,
        metrics: body.metrics,
        recentActivity: (body.recentActivity ?? []).slice(0, RECENT_ACTIVITY_LIMIT),
      }
    },
  })
}
