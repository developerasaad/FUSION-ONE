// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * purchases/api.ts — the supplier-bill register, detail and eligibility
 * queries (MOBILE PLATFORM BINDING).
 *
 * Route-ID-first reads: the bill's own row owns its FY, so no read needs a
 * prior FY discovery request (the backend resolves the open year itself and
 * echoes the resolved FYContext in every FY-scoped response). The canonical
 * wire types, endpoint identities + path builders, the register page size
 * and the eligible-set response body live in @fusion-one/core
 * (domains/purchases/contracts.ts) and are shared with the web target; the
 * hooks below are the Expo application's TanStack bindings only.
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  PURCHASES_PAGE_KEY,
  PURCHASE_DETAIL_KEY,
  PURCHASE_ELIGIBLE_KEY,
  PURCHASE_ELIGIBILITY_PATH,
  purchaseDetailPath,
  purchasesListPath,
  type PaginatedResponse,
  type PurchaseDetail,
  type PurchaseEligibleItemsResponse,
  type PurchaseRow,
} from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const purchasesKeys = {
  /** The paginated purchases register. Keyed by the explicit historical FY
   *  (null for normal operation — the backend resolves the open year) + the
   *  server search text. Cursor state lives inside the infinite query. */
  page: (fy: string | null, search: string) => [...PURCHASES_PAGE_KEY, { fy, search }] as const,
  detail: (purchaseId: string) => [...PURCHASE_DETAIL_KEY, purchaseId] as const,
  /** Eligible existing devices — a GLOBAL, year-independent set (the cache
   *  key partitions by the working-year id for legacy callers; the mobile
   *  application passes '' — the backend resolves the open year). */
  eligible: (fyId: string) => [...PURCHASE_ELIGIBLE_KEY, fyId] as const,
}

// ── Register (server-paginated, no FY discovery gate) ───────────────────────

/**
 * usePurchasesPage — the bounded, server-paginated supplier-bill register
 * (page size 25, the core's PURCHASES_PAGE_SIZE).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the mobile application has no
 * historical browse context yet). `search` is the server-side search text.
 * Cursor pagination is handled by TanStack infinite query; the shared
 * use-list-pagination hook derives the list state.
 */
export function usePurchasesPage(fy: string | null, search: string) {
  return useInfiniteQuery({
    queryKey: purchasesKeys.page(fy, search),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<PurchaseRow>>(purchasesListPath(fy, search, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Purchase detail (route-ID-first — no FY discovery, no prerequisite list) ─

/** One purchase detail read — the compact read-only view
 *  (purchases.PurchaseView): the bill with its party embed, the line-item
 *  COUNT (never an array), the authoritative action capabilities, the
 *  record's FY context and the canonical document version. */
export async function fetchPurchaseDetail(
  purchaseId: string,
  signal?: AbortSignal,
): Promise<PurchaseDetail> {
  return apiFetch<PurchaseDetail>(purchaseDetailPath(purchaseId), { signal })
}

/** Cached purchase detail — consumed by the detail screen. */
export function usePurchaseDetail(purchaseId: string | null, enabled = true) {
  return useQuery({
    queryKey: purchasesKeys.detail(purchaseId ?? ''),
    enabled: !!purchaseId && enabled,
    queryFn: ({ signal }) => fetchPurchaseDetail(purchaseId!, signal),
  })
}

// ── The existing-device picker (the purchase-eligibility set) ───────────────

/**
 * usePurchaseEligibleItems — an existing inventory device whose acquisition
 * has never been recorded on a supplier bill (manual entries and their
 * carried-forward lineage — in stock OR already sold). Authoritative
 * eligibility lives in the server (/api/inventory/purchase-eligibility — the
 * Go port of the list_purchase_eligible_items RPC, migration 0020); this
 * hook is the ONE shared mobile read for the purchase editor's
 * existing-device picker. The eligible set is GLOBAL (year-independent — the
 * 0022 canonical device model): no fy scope, so the query is enabled
 * unconditionally.
 */
export function usePurchaseEligibleItems(enabled = true) {
  return useQuery({
    queryKey: purchasesKeys.eligible(''),
    enabled,
    queryFn: async ({ signal }): Promise<PurchaseEligibleItemsResponse['items']> => {
      const { items } = await apiFetch<PurchaseEligibleItemsResponse>(
        PURCHASE_ELIGIBILITY_PATH,
        { signal },
      )
      return items
    },
  })
}
