// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { PaginatedResponse } from '@/features/financial-year/api'

// ── Query keys ──────────────────────────────────────────────────────────────

export const salesKeys = {
  /** The paginated sales list. Keyed by the explicit historical FY (null for
   *  normal operation — the backend resolves the open year) + the server
   *  search text. Cursor state lives inside the infinite query. */
  page: (fy: string | null, search: string) => ['sales-page', { fy, search }] as const,
  detail: (saleId: string) => ['sale-detail', saleId] as const,
}

// ── Types ───────────────────────────────────────────────────────────────────

export interface SaleRow {
  id: string
  bill_number: string
  date: string
  financial_year_id: string
  party_id: string
  parties?: { name: string | null; number: string | null } | null
  total: number
  discount: number
  trade_in_credit: number
  final_total: number
  paid: number
  due: number
  bank_account_id: string
  status: 'active' | 'cancelled'
  /** The proforma this sale was converted from (null for direct sales). */
  proforma_id?: string | null
}

/**
 * A trade-in as the domain models it: the TRANSACTIONAL relationship
 * (credit, quoted MRP) plus the received device, whose physical identity
 * lives in Inventory — the single source of truth. Documents are NOT part
 * of trade-ins; they belong exclusively to parties.
 */
export interface SaleTradeIn {
  id: string
  inventory_item_id: string
  credit_value: number
  mrp: number | null
  inventory_items?: {
    id: string
    brand: string | null
    model: string | null
    imei: string | null
    ram_rom: string | null
    color: string | null
    status: 'in_stock' | 'sold'
  } | null
}

/**
 * The backend-issued canonical document version — the authoritative client
 * PDF-cache validator (null when the document is not currently renderable).
 */
export interface DocumentVersionRef {
  version: string
}

export interface SaleDetail {
  sale: (SaleRow & { parties?: { name: string | null; number: string | null; address: string | null } | null }) | null
  document: DocumentVersionRef | null
  items: Array<{
    id: string
    sold_price: number
    inventory_item_id: string
    inventory_items?: {
      brand: string | null
      model: string | null
      imei: string | null
      ram_rom: string | null
      color: string | null
      base_selling_price: number | null
    } | null
  }>
  tradeIns: SaleTradeIn[]
  store: Record<string, unknown> | null
}

// ── Page data (sales list — server-paginated, no FY discovery gate) ─────────

/** The page size for the sales list. */
const SALES_PAGE_SIZE = 25

/**
 * useSalesPage — the bounded, server-paginated sales list.
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the FY
 * list merely to construct this request). `search` is the server-side search
 * text. Cursor pagination is handled by TanStack infinite query; the shared
 * `useInfiniteListPagination` derives the list state.
 */
export function useSalesPage(fy: string | null, search: string) {
  return useInfiniteQuery({
    queryKey: salesKeys.page(fy, search),
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      if (search) params.set('search', search)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(SALES_PAGE_SIZE))
      return apiFetch<PaginatedResponse<SaleRow>>(`/api/sales?${params.toString()}`, { signal })
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Sale detail (route-ID-first — no FY discovery, no prerequisite list) ─────

/** The /api/sales/{id} body (the server names the trade-in array
 *  `trade_ins`; the app's detail shape keeps its established `tradeIns`). */
interface SaleDetailApi {
  sale: SaleDetail['sale']
  items: SaleDetail['items']
  trade_ins: SaleTradeIn[]
  store: Record<string, unknown> | null
  document: DocumentVersionRef | null
}

export async function fetchSaleDetail(saleId: string, signal?: AbortSignal): Promise<SaleDetail> {
  // Route-ID-first: the sale's own row owns its FY — no `?fy=` needed and no
  // prerequisite list request. One compact metadata request.
  const body = await apiFetch<SaleDetailApi>(`/api/sales/${saleId}`, { signal })
  return {
    sale: body.sale,
    items: body.items,
    tradeIns: body.trade_ins,
    store: body.store,
    document: body.document ?? null,
  }
}

/** Cached sale detail — consumed by the detail page, edit page, the sales
 *  list's lazy ⋮ loading, and the invoice builders. */
export function useSaleDetail(saleId: string | null, enabled = true) {
  return useQuery({
    queryKey: salesKeys.detail(saleId ?? ''),
    enabled: !!saleId && enabled,
    queryFn: ({ signal }) => fetchSaleDetail(saleId!, signal),
  })
}

// ── Sale edit view (route-ID-first — the editable representation) ────────────

/** The /api/sales/{id}/edit body — the editable representation the sale
 *  editor consumes (same shape as the detail view; the backend derives the
 *  FY from the sale row, so no `?fy=` and no FY discovery gate). */
export interface SaleEditView {
  sale: SaleDetail['sale']
  items: SaleDetail['items']
  trade_ins: SaleTradeIn[]
  store: Record<string, unknown> | null
  document: DocumentVersionRef | null
}

/** Normalize the API body (server `trade_ins`) to the app's `tradeIns` shape. */
function normalizeSaleEditView(body: SaleEditView): SaleDetail {
  return {
    sale: body.sale,
    items: body.items,
    tradeIns: body.trade_ins,
    store: body.store,
    document: body.document ?? null,
  }
}

/** Cached editable representation for the sale editor — fetched from the
 *  route ID (the sale's own row owns its FY; no FY discovery gate). Same shape
 *  as the detail view, but a separate cache key so the editor never serves a
 *  stale detail payload (and vice versa). */
export function useSaleEditView(saleId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['sale-edit', saleId ?? ''],
    enabled: !!saleId && enabled,
    queryFn: async ({ signal }) => {
      const body = await apiFetch<SaleEditView>(`/api/sales/${saleId!}/edit`, { signal })
      return normalizeSaleEditView(body)
    },
  })
}
