// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Analytics read layer — the typed fetchers + hooks over the Go
 * analytics endpoints (`/api/analytics/{overview|sales|money|inventory|purchase}`)
 * (WEB PLATFORM BINDING).
 *
 * The computation canon (business metrics, trends, breakdowns, registers)
 * lives server-side; every hook returns the Go response typed, and the pages
 * render it directly. Query conventions follow the app's established
 * patterns exactly:
 *
 *   - one query key factory under the semantic ['analytics'] prefix, so
 *     every business mutation's invalidation (features/invalidate.ts)
 *     refreshes the analytics surfaces;
 *   - the hook is ALWAYS enabled — the backend resolves the financial year
 *     itself when no `fy` is sent (the optional historical `?fy=<closed-id>`
 *     is the only time `fy` is non-null);
 *   - ONE canonical request descriptor (AnalyticsRequest) drives BOTH the
 *     query key and the request URL, so equivalent requests always share
 *     one cache identity — see request.ts for the descriptor's contract.
 *
 * Backend echo: every analytics response carries `fy: FYContext` (the
 * resolved financial year — the open year when no `?fy=` was sent, or the
 * closed historical year when one was). The pages read the echo for the
 * FY label + read-only mode (no prior `/api/financial-years` discovery is
 * needed).
 *
 * Unified application milestone 2 (batch 5b): the wire types, the register
 * contracts, the endpoint identities + path builders, the cache key family
 * and the canonical request identity live in @fusion-one/core
 * (domains/analytics/contracts.ts). This module re-exports them so
 * existing web consumer paths stay stable during the staged consumer
 * migration; the hooks below are the web query bindings only.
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

// Stable re-exports (canonical definitions live in @fusion-one/core):
export { analyticsKeys, analyticsRequest } from '@fusion-one/core'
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
export { DEFAULT_PURCHASE_CONTROLS } from '@fusion-one/core'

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

// ── The canonical paginated register contracts (REARCH-3) ───────────────────
//
// ONE register contract per analytics surface: bounded keyset pages in
// the established {items, page, fy, period} envelope; summary metrics
// and detailed records are separate read concerns — the register loads
// independently of the tab summary and never blocks it.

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

/** GET /api/analytics/purchase/register — the paginated register with the
 * interactive working set (search/supplier/status/sort) evaluated
 * server-side; the response carries the facet list and the filtered
 * working-set totals. */
export function useAnalyticsPurchaseRegister(request: AnalyticsRequest, controls: PurchaseRegisterControls) {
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
