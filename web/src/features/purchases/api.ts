// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { FinancialYear } from '@/features/types'
import type { PaginatedResponse } from '@/features/financial-year/api'

export const purchaseKeys = {
  /** The paginated purchases list. Keyed by the explicit historical FY (null
   *  for normal operation — the backend resolves the open year) + the server
   *  search text. Cursor state lives inside the infinite query. */
  page: (fy: string | null, search: string) => ['purchases-page', { fy, search }] as const,
  detail: (purchaseId: string) => ['purchase-detail', purchaseId] as const,
  /** Eligible existing devices — a GLOBAL, year-independent set (the cache
   *  key partitions by the working-year id for legacy callers; the new
   *  architecture passes '' and the backend resolves the open year). */
  eligible: (fyId: string) => ['purchase-eligible', fyId] as const,
}

/**
 * An existing inventory device whose acquisition has never been recorded
 * on a supplier bill (manual entries and their carried-forward lineage —
 * in stock OR already sold). Authoritative eligibility lives in the
 * server (/api/inventory/purchase-eligibility — the Go port of the
 * list_purchase_eligible_items RPC, migration 0020); this hook is the ONE
 * shared read for the Inventory row action and the New Purchase
 * existing-device picker.
 */
export interface PurchaseEligibleItem {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string | null
  purchase_price: number
  base_selling_price: number
  status: 'in_stock' | 'sold'
}

export function usePurchaseEligibleItems(selectedYear?: FinancialYear | null, fyLoading?: boolean) {
  return useQuery({
    queryKey: purchaseKeys.eligible(selectedYear?.id ?? ''),
    // The eligible set is GLOBAL (year-independent). The new architecture
    // passes no FY context — the backend resolves the open year itself, so
    // the query is enabled unconditionally. Legacy callers that pass an
    // explicit selectedYear still gate on it (status 'open') for parity.
    enabled: selectedYear ? (!fyLoading && selectedYear.status === 'open') : true,
    queryFn: async ({ signal }) => {
      // The GLOBAL eligible set (0022): no fy scope — canonical devices
      // from ANY acquisition year, not just the working year's.
      const { items } = await apiFetch<{ items: PurchaseEligibleItem[] }>(
        '/api/inventory/purchase-eligibility',
        { signal },
      )
      return items
    },
  })
}

export interface PurchaseRow {
  id: string
  bill_number: string
  date: string
  financial_year_id: string
  party_id: string
  parties?: { name: string | null; number: string | null } | null
  total: number
  paid: number
  due: number
  bank_account_id: string
  status: 'active' | 'cancelled'
}

/** The backend-issued canonical document version (the client PDF-cache validator). */
export interface DocumentVersionRef {
  version: string
}

export interface PurchaseDetail {
  purchase: (PurchaseRow & { parties?: { name: string | null; number: string | null; address: string | null } | null }) | null
  document: DocumentVersionRef | null
  items: Array<{
    id: string
    /** The bill's recorded line cost (migration 0020 snapshot). */
    item_cost: number | null
    inventory_items?: {
      brand: string | null
      model: string | null
      imei: string | null
      ram_rom: string | null
      color: string | null
      purchase_price: number | null
      status: string | null
    } | null
  }>
  store: Record<string, unknown> | null
}

// ── Page data (purchases list — server-paginated, no FY discovery gate) ─────

/** The page size for the purchases list. */
const PURCHASES_PAGE_SIZE = 25

/**
 * usePurchasesPage — the bounded, server-paginated purchases list.
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the FY
 * list merely to construct this request). `search` is the server-side search
 * text. Cursor pagination is handled by TanStack infinite query; the shared
 * `useInfiniteListPagination` derives the list state.
 */
export function usePurchasesPage(fy: string | null, search: string) {
  return useInfiniteQuery({
    queryKey: purchaseKeys.page(fy, search),
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      if (search) params.set('search', search)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(PURCHASES_PAGE_SIZE))
      return apiFetch<PaginatedResponse<PurchaseRow>>(`/api/purchases?${params.toString()}`, { signal })
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

export async function fetchPurchaseDetail(
  purchaseId: string,
  signal?: AbortSignal,
): Promise<PurchaseDetail> {
  // One request: the bill with its party embed, the line items with their
  // inventory embeds, and the raw store row (date-desc ordering follows the
  // working list pages).
  return apiFetch<PurchaseDetail>(`/api/purchases/${purchaseId}`, { signal })
}

export function usePurchaseDetail(purchaseId: string | null) {
  return useQuery({
    queryKey: purchaseKeys.detail(purchaseId ?? ''),
    enabled: !!purchaseId,
    queryFn: ({ signal }) => fetchPurchaseDetail(purchaseId!, signal),
  })
}
