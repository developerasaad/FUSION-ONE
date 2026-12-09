// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Analytics read layer — the typed fetchers + hooks over the Go
 * analytics endpoints (`/api/analytics/{overview|sales|money|inventory|purchase}`).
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
 *     one cache identity — see the descriptor's contract below.
 *
 * Backend echo: every analytics response carries `fy: FYContext` (the
 * resolved financial year — the open year when no `?fy=` was sent, or the
 * closed historical year when one was). The pages read the echo for the
 * FY label + read-only mode (no prior `/api/financial-years` discovery is
 * needed).
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { FYContext } from '@/features/financial-year/api'
import { analyticsRequest } from './request'
import type { AnalyticsRequest } from './request'

// The canonical request identity is re-exported so consumers keep ONE import
// surface; the model itself lives in request.ts (pure, mock-friendly).
export { analyticsRequest }
export type { AnalyticsRequest }

// ── Keys ─────────────────────────────────────────────────────────────────────

export const analyticsKeys = {
  /** Root prefix — the semantic invalidation target for business mutations. */
  all: ['analytics'] as const,
  /** One tab's dataset: FY + the canonical request identity. */
  tab: (tab: AnalyticsTab, request: AnalyticsRequest) =>
    ['analytics', tab, request.fy ?? '', { preset: request.preset, from: request.from, to: request.to }] as const,
}

export type AnalyticsTab = 'overview' | 'sales' | 'money' | 'inventory' | 'purchase'

// The canonical AnalyticsRequest + analyticsRequest() live in request.ts
// (imported above) — the descriptor's contract is documented there.

// ── Shared response shapes ───────────────────────────────────────────────────

/** The period echo every analytics response carries. */
export interface AnalyticsPeriodEcho {
  preset: 'fy' | 'month' | 'quarter' | 'custom'
  from: string
  to: string
}

/** Fields present on every analytics response. The `fy` echo is the backend's
 *  resolved financial year — used by pages for the FY label + read-only mode. */
export interface AnalyticsEnvelope {
  period: AnalyticsPeriodEcho
  today: string
  readOnly: boolean
  /** The backend's resolved-FY echo (open year when no `?fy=`; closed year when
   *  an explicit historical id was sent). */
  fy: FYContext
}

/** One month point of the business trend (money + sales/purchases). */
export interface MonthTrendPoint {
  /** 'YYYY-MM'. */
  month: string
  sales: number
  purchases: number
  paymentsIn: number
  paymentsOut: number
}

export interface TopProductRow {
  key: string
  brand: string
  model: string
  units: number
  revenue: number
}

export interface TopCustomerRow {
  partyId: string
  name: string
  invoiceCount: number
  revenue: number
  due: number
}

export interface AnalyticsPositions {
  receivables: number
  payables: number
  inventoryUnits: number
  inventoryValue: number
}

export interface StockComposition {
  regularUnits: number
  regularValue: number
  tradeInUnits: number
  tradeInValue: number
}

export interface AgeingBucket {
  label: string
  count: number
  amount: number
}

// ── Response types (one per tab endpoint) ────────────────────────────────────

export interface AnalyticsOverviewResponse extends AnalyticsEnvelope {
  positions: AnalyticsPositions
  kpis: {
    sales: number
    purchases: number
    paymentsIn: number
    paymentsOut: number
    receivables: number
    payables: number
    inventoryValue: number
    tradeInValue: number
    invoiceCount: number
    averageInvoiceValue: number
  }
  trend: MonthTrendPoint[]
  topProducts: TopProductRow[]
  topCustomers: TopCustomerRow[]
}

export interface AnalyticsSalesResponse extends AnalyticsEnvelope {
  metrics: {
    totalSales: number
    invoiceCount: number
    averageInvoiceValue: number
    paidSales: number
    outstandingSales: number
    highestSale: number
    tradeInCredit: number
    discount: number
    cancelledCount: number
  }
  trend: MonthTrendPoint[]
  /** Always exactly three, ordered paid / partial / unpaid. */
  states: Array<{ state: 'paid' | 'partial' | 'unpaid'; count: number; value: number }>
  topProducts: TopProductRow[]
  topCustomers: TopCustomerRow[]
  tradeIns: {
    received: number
    value: number
    soldSinceReceipt: number
    stillInStock: number
  }
  composition: StockComposition
}

export interface AnalyticsMoneyResponse extends AnalyticsEnvelope {
  positions: AnalyticsPositions
  /** The date receivable ageing is measured from. */
  ageReference: string
  flows: {
    moneyIn: number
    moneyOut: number
    netMovement: number
    paymentsInCount: number
    paymentsOutCount: number
  }
  trend: MonthTrendPoint[]
  methods: Array<{ label: string; moneyIn: number; moneyOut: number }>
  /** Four buckets. */
  ageing: AgeingBucket[]
  outstandingRows: Array<{
    partyId: string
    name: string
    due: number
    invoiceCount: number
    oldest: string
    ageDays: number
  }>
  outstandingPurchases: Array<{
    key: string
    billNumber: string
    party: string
    due: number
    date: string
    ageDays: number
  }>
  receivables: number
  payables: number
}

export interface AnalyticsInventoryResponse extends AnalyticsEnvelope {
  today: string
  valuation: {
    units: number
    costValue: number
    sellingValue: number
    potentialMargin: number
  }
  composition: StockComposition
  ageing: {
    buckets: AgeingBucket[]
    averageAgeDays: number
    oldestAgeDays: number
    aged90Plus: { count: number; value: number }
    tradeInAged60Plus: { count: number; value: number }
  }
  brands: Array<{ brand: string; count: number; costValue: number; sellingValue: number }>
  acquiredInPeriod: number
  acquiredCost: number
}

export interface AnalyticsPurchaseResponse extends AnalyticsEnvelope {
  metrics: {
    totalPurchases: number
    billCount: number
    averageBillValue: number
    paidPurchases: number
    outstandingPurchases: number
    virtualBillCount: number
  }
  /** Label points ('Apr 2026' monthly / '12 Oct 2026' daily). */
  trend: Array<{ label: string; value: number }>
}

// ── Request URLs (built from the SAME canonical descriptor as the keys) ─────

function analyticsUrl(tab: AnalyticsTab, request: AnalyticsRequest): string {
  const params = new URLSearchParams({ period: request.preset })
  // The backend resolves the open year when `fy` is absent; an explicit
  // historical id is the only time `fy` is sent.
  if (request.fy) params.set('fy', request.fy)
  // Only the custom preset sends bounds — and the descriptor carries them
  // only for custom, so the URL construction needs no second rule.
  if (request.preset === 'custom') {
    params.set('from', request.from)
    params.set('to', request.to)
  }
  return `/api/analytics/${tab}?${params.toString()}`
}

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
    queryFn: ({ signal }) => apiFetch<T>(analyticsUrl(tab, request), { signal }),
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

/** The paginated-register page descriptor (the lists' envelope). */
export interface RegisterPage {
  next_cursor: string | null
  has_more: boolean
}

/** The register envelope every register endpoint returns. */
export interface RegisterEnvelope<T> {
  fy: FYContext
  period: AnalyticsPeriodEcho
  items: T[]
  page: RegisterPage
}

/** One sales-register row (active invoices of the period). */
export interface SalesRegisterItem {
  id: string
  date: string
  billNumber: string
  itemName: string
  customer: string
  items: number
  total: number
  paid: number
  due: number
  state: 'paid' | 'partial' | 'unpaid'
}

/** One money-register row (merged in/out payments of the period). */
export interface MoneyRegisterItem {
  id: string
  date: string
  direction: 'in' | 'out'
  party: string
  document: string
  method: string
  account: string
  amount: number
}

/** One inventory-register row (current in-stock devices). */
export interface InventoryRegisterItem {
  id: string
  brand: string
  model: string
  imei: string
  source: 'purchase' | 'trade_in'
  acquired: string
  ageDays: number
  cost: number
  selling: number
}

/** One purchase-register row (real bills of the period). */
export interface PurchaseRegisterItem {
  id: string
  date: string
  billNumber: string
  supplier: string
  itemName: string
  total: number
  paid: number
  balance: number
  state: 'paid' | 'partial' | 'unpaid'
}

/** The purchase register's interactive working-set params (server-side). */
export interface PurchaseRegisterControls {
  search: string
  supplier: string
  status: '' | 'paid' | 'partial' | 'unpaid'
  sort: 'newest' | 'oldest' | 'amount-high' | 'amount-low' | 'balance-high'
}

export const DEFAULT_PURCHASE_CONTROLS: PurchaseRegisterControls = {
  search: '',
  supplier: '',
  status: '',
  sort: 'newest',
}

/** The purchase register's facet + working-set totals response extras. */
export interface PurchaseRegisterExtras {
  facets: { suppliers: string[] }
  totals: { count: number; total: number; paid: number; balance: number }
}

const REGISTER_PAGE_SIZE = 25

function registerUrl(tab: 'sales' | 'money' | 'inventory', request: AnalyticsRequest): string {
  const params = new URLSearchParams({ period: request.preset })
  if (request.fy) params.set('fy', request.fy)
  if (request.preset === 'custom') {
    params.set('from', request.from)
    params.set('to', request.to)
  }
  return `/api/analytics/${tab}/register?${params.toString()}`
}

function purchaseRegisterUrl(request: AnalyticsRequest, controls: PurchaseRegisterControls): string {
  const params = new URLSearchParams({ period: request.preset })
  if (request.fy) params.set('fy', request.fy)
  if (request.preset === 'custom') {
    params.set('from', request.from)
    params.set('to', request.to)
  }
  if (controls.search.trim()) params.set('search', controls.search.trim())
  if (controls.supplier) params.set('supplier', controls.supplier)
  if (controls.status) params.set('status', controls.status)
  if (controls.sort !== 'newest') params.set('sort', controls.sort)
  return `/api/analytics/purchase/register?${params.toString()}`
}

/** GET /api/analytics/sales/register — the paginated sales register. */
export function useAnalyticsSalesRegister(request: AnalyticsRequest) {
  return useInfiniteQuery({
    queryKey: [...analyticsKeys.tab('sales', request), 'register'],
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<RegisterEnvelope<SalesRegisterItem>>(
        registerUrl('sales', request) + (pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : '') + `&limit=${REGISTER_PAGE_SIZE}`,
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
        registerUrl('money', request) + (pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : '') + `&limit=${REGISTER_PAGE_SIZE}`,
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
        registerUrl('inventory', request) + (pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : '') + `&limit=${REGISTER_PAGE_SIZE}`,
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
        purchaseRegisterUrl(request, controls) +
          (pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : '') +
          `&limit=${REGISTER_PAGE_SIZE}`,
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}
