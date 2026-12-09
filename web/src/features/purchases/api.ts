// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * purchases/api.ts — the supplier-bill register, detail and eligibility
 * queries (WEB PLATFORM BINDING).
 *
 * Unified application milestone 2: the canonical wire types (PurchaseRow,
 * PurchaseDetail, PurchaseEligibleItem, the shared DocumentVersionRef), the
 * endpoint identities and path builders, the register page size and the
 * eligible-set response body moved to @fusion-one/core
 * (domains/purchases/contracts.ts and documents/contracts.ts). This module
 * re-exports them so existing web consumer paths stay stable during the
 * staged consumer migration; the hooks below are the web query bindings
 * only.
 */
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import {
  PURCHASES_PAGE_KEY,
  PURCHASE_DETAIL_KEY,
  PURCHASE_ELIGIBLE_KEY,
  PURCHASE_ELIGIBILITY_PATH,
  purchaseDetailPath,
  purchasesListPath,
  type FinancialYear,
  type PaginatedResponse,
  type PurchaseDetail,
  type PurchaseEligibleItemsResponse,
  type PurchaseRow,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export {
  PURCHASES_PAGE_SIZE,
  PURCHASES_PATH,
  PURCHASE_ELIGIBILITY_PATH,
  purchaseDetailPath,
  purchasePaymentsPath,
  purchasesListPath,
} from '@fusion-one/core'
export type {
  DocumentVersionRef,
  PurchaseDetail,
  PurchaseEligibleItem,
  PurchaseEligibleItemsResponse,
  PurchaseRow,
} from '@fusion-one/core'

export const purchaseKeys = {
  /** The paginated purchases list. Keyed by the explicit historical FY (null
   *  for normal operation — the backend resolves the open year) + the server
   *  search text. Cursor state lives inside the infinite query. */
  page: (fy: string | null, search: string) => [...PURCHASES_PAGE_KEY, { fy, search }] as const,
  detail: (purchaseId: string) => [...PURCHASE_DETAIL_KEY, purchaseId] as const,
  /** Eligible existing devices — a GLOBAL, year-independent set (the cache
   *  key partitions by the working-year id for legacy callers; the new
   *  architecture passes '' and the backend resolves the open year). */
  eligible: (fyId: string) => [...PURCHASE_ELIGIBLE_KEY, fyId] as const,
}

/**
 * usePurchaseEligibleItems — an existing inventory device whose acquisition
 * has never been recorded on a supplier bill (manual entries and their
 * carried-forward lineage — in stock OR already sold). Authoritative
 * eligibility lives in the server (/api/inventory/purchase-eligibility —
 * the Go port of the list_purchase_eligible_items RPC, migration 0020);
 * this hook is the ONE shared read for the Inventory row action and the
 * New Purchase existing-device picker.
 */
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
      const { items } = await apiFetch<PurchaseEligibleItemsResponse>(
        PURCHASE_ELIGIBILITY_PATH,
        { signal },
      )
      return items
    },
  })
}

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
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<PurchaseRow>>(purchasesListPath(fy, search, pageParam), { signal }),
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
  return apiFetch<PurchaseDetail>(purchaseDetailPath(purchaseId), { signal })
}

export function usePurchaseDetail(purchaseId: string | null) {
  return useQuery({
    queryKey: purchaseKeys.detail(purchaseId ?? ''),
    enabled: !!purchaseId,
    queryFn: ({ signal }) => fetchPurchaseDetail(purchaseId!, signal),
  })
}
