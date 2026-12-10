// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * analytics/api.ts — the Analytics read layer (MOBILE PLATFORM BINDING): the
 * typed hooks over the Go analytics endpoints
 * (`/api/analytics/{overview|sales|money|inventory|purchase}` + the four
 * paginated registers).
 *
 * The computation canon (business metrics, trends, breakdowns, registers)
 * lives server-side; every hook returns the Go response typed, and the tab
 * surfaces render it directly. Query conventions follow the app's
 * established patterns exactly (the same contract the web binding keeps):
 *
 *   - ONE canonical request descriptor (AnalyticsRequest, built by the core's
 *     analyticsRequest()) drives BOTH the cache key and the request URL —
 *     analyticsKeys/tab — so equivalent requests always share one cache
 *     identity. REQUEST-IDENTITY SEMANTICS (the architecture rule the core
 *     owns): 'fy' | 'month' | 'quarter' are backend-resolved presets that
 *     carry NO client bounds in the identity; ONLY the custom preset carries
 *     the user-selected from/to — the resolved display bounds the FY echo
 *     populates are presentation metadata and never mint a second identity;
 *   - the hooks are ALWAYS enabled — the backend resolves the financial year
 *     itself when no `fy` is sent (the optional historical `?fy=<closed-id>`
 *     is the only time `fy` is non-null — the mobile historical-FY context);
 *   - the registers are the SEPARATE paginated reads (REARCH-3): bounded
 *     keyset pages in the {items, page, fy, period} envelope; they load
 *     independently of their tab summary and never block it.
 *
 * Backend echo: every analytics response carries `fy: FYContext` (the
 * resolved financial year — the open year when no `fy` was sent, or the
 * closed historical year when one was). The workspace reads the echo for
 * the FY label + read-only mode and clamps the period resolver to the FY
 * bounds (no prior /api/financial-years discovery is needed).
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  analyticsKeys,
  analyticsPurchaseRegisterPath,
  analyticsRegisterPath,
  analyticsTabPath,
  type AnalyticsEnvelope,
  type AnalyticsInventoryResponse,
  type AnalyticsMoneyResponse,
  type AnalyticsOverviewResponse,
  type AnalyticsPurchaseResponse,
  type AnalyticsRequest,
  type AnalyticsSalesResponse,
  type AnalyticsTab,
  type InventoryRegisterItem,
  type MoneyRegisterItem,
  type PurchaseRegisterControls,
  type PurchaseRegisterExtras,
  type PurchaseRegisterItem,
  type RegisterEnvelope,
  type SalesRegisterItem,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core).
export { DEFAULT_PURCHASE_CONTROLS, analyticsKeys, analyticsRequest } from '@fusion-one/core'
export type {
  AgeingBucket,
  AnalyticsEnvelope,
  AnalyticsInventoryResponse,
  AnalyticsMoneyResponse,
  AnalyticsOverviewResponse,
  AnalyticsPeriodEcho,
  AnalyticsPositions,
  AnalyticsPurchaseResponse,
  AnalyticsRequest,
  AnalyticsSalesResponse,
  AnalyticsTab,
  InventoryRegisterItem,
  MonthTrendPoint,
  MoneyRegisterItem,
  PurchaseRegisterControls,
  PurchaseRegisterExtras,
  PurchaseRegisterItem,
  RegisterEnvelope,
  RegisterPage,
  SalesRegisterItem,
  StockComposition,
  TopCustomerRow,
  TopProductRow,
} from '@fusion-one/core'

// ── Hooks (one per tab) ──────────────────────────────────────────────────────

/**
 * The shared tab query: keyed by tab + the canonical request descriptor.
 * The hook is ALWAYS enabled — the backend resolves the FY when no `fy` is
 * sent. `fy` is null for normal operation (the backend uses the open year);
 * a closed-fy id is the only time it is non-null (historical browse).
 */
function useAnalyticsTab<T extends AnalyticsEnvelope>(
  tab: AnalyticsTab,
  request: AnalyticsRequest,
): UseQueryResult<T> {
  return useQuery({
    queryKey: analyticsKeys.tab(tab, request),
    queryFn: ({ signal }) => apiFetch<T>(analyticsTabPath(tab, request), { signal }),
  })
}

/** GET /api/analytics/overview — the executive period + position view. */
export function useAnalyticsOverview(request: AnalyticsRequest) {
  return useAnalyticsTab<AnalyticsOverviewResponse>('overview', request)
}

/** GET /api/analytics/sales — sales metrics, split, leaders and register. */
export function useAnalyticsSales(request: AnalyticsRequest) {
  return useAnalyticsTab<AnalyticsSalesResponse>('sales', request)
}

/** GET /api/analytics/money — flows, methods, ageing and outstanding rows. */
export function useAnalyticsMoney(request: AnalyticsRequest) {
  return useAnalyticsTab<AnalyticsMoneyResponse>('money', request)
}

/** GET /api/analytics/inventory — valuation, composition, ageing, register. */
export function useAnalyticsInventory(request: AnalyticsRequest) {
  return useAnalyticsTab<AnalyticsInventoryResponse>('inventory', request)
}

/** GET /api/analytics/purchase — purchase metrics, trend and register. */
export function useAnalyticsPurchase(request: AnalyticsRequest) {
  return useAnalyticsTab<AnalyticsPurchaseResponse>('purchase', request)
}

// ── The canonical paginated register contracts (REARCH-3) ────────────────────

/** GET /api/analytics/sales/register — the paginated sales register. */
export function useAnalyticsSalesRegister(request: AnalyticsRequest) {
  return useInfiniteQuery({
    queryKey: [...analyticsKeys.tab('sales', request), 'register'],
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<RegisterEnvelope<SalesRegisterItem>>(
        analyticsRegisterPath('sales', request, pageParam),
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

/** GET /api/analytics/money/register — the paginated payment register. */
export function useAnalyticsMoneyRegister(request: AnalyticsRequest) {
  return useInfiniteQuery({
    queryKey: [...analyticsKeys.tab('money', request), 'register'],
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<RegisterEnvelope<MoneyRegisterItem>>(
        analyticsRegisterPath('money', request, pageParam),
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

/** GET /api/analytics/inventory/register — the paginated stock register. */
export function useAnalyticsInventoryRegister(request: AnalyticsRequest) {
  return useInfiniteQuery({
    queryKey: [...analyticsKeys.tab('inventory', request), 'register'],
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<RegisterEnvelope<InventoryRegisterItem>>(
        analyticsRegisterPath('inventory', request, pageParam),
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

/**
 * GET /api/analytics/purchase/register — the paginated register with the
 * interactive working set (search/supplier/status/sort evaluated
 * server-side); the response carries the facet list and the filtered
 * working-set totals. The controls ride the query key (a changed control is
 * a fresh first page), exactly like the web binding.
 */
export function useAnalyticsPurchaseRegister(
  request: AnalyticsRequest,
  controls: PurchaseRegisterControls,
) {
  return useInfiniteQuery({
    queryKey: [
      ...analyticsKeys.tab('purchase', request),
      'register',
      { search: controls.search.trim(), supplier: controls.supplier, status: controls.status, sort: controls.sort },
    ],
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<RegisterEnvelope<PurchaseRegisterItem> & PurchaseRegisterExtras>(
        analyticsPurchaseRegisterPath(request, controls, pageParam),
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}
