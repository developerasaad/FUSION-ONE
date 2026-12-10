// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * sales/api.ts — the sales register + detail/edit queries (WEB PLATFORM
 * BINDING).
 *
 * Route-ID-first reads: the sale's own row owns its FY, so no read needs a
 * prior FY discovery request (Go resolves the open year itself and echoes
 * the resolved FYContext in every FY-scoped response).
 *
 * Unified application milestone 2: the canonical wire types (SaleRow,
 * SaleTradeIn, SaleDetail, the detail/edit response bodies, the shared
 * DocumentVersionRef), the endpoint identities and path builders, the
 * register page size and the pure detail derivation moved to
 * @fusion-one/core (domains/sales/contracts.ts and documents/contracts.ts).
 * This module re-exports them so existing web consumer paths stay stable
 * during the staged consumer migration; the hooks below are the web query
 * bindings only.
 */
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import {
  SALE_DETAIL_KEY,
  SALES_PAGE_KEY,
  saleDetailFromBody,
  saleDetailPath,
  saleEditViewFromBody,
  saleEditViewPath,
  salesListPath,
  type PaginatedResponse,
  type SaleDetail,
  type SaleDetailResponse,
  type SaleEditViewResponse,
  type SaleRow,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export { SALES_PAGE_SIZE, SALES_PATH, saleDetailFromBody, saleDetailPath, saleEditViewFromBody, saleEditViewPath, salesListPath } from '@fusion-one/core'
export type {
  DocumentVersionRef,
  SaleActions,
  SaleCounts,
  SaleDetail,
  SaleDetailItem,
  SaleDetailResponse,
  SaleEditDetail,
  SaleEditViewResponse,
  SaleRow,
  SaleTradeIn,
} from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const salesKeys = {
  /** The paginated sales list. Keyed by the explicit historical FY (null for
   *  normal operation — the backend resolves the open year) + the server
   *  search text. Cursor state lives inside the infinite query. */
  page: (fy: string | null, search: string) => [...SALES_PAGE_KEY, { fy, search }] as const,
  detail: (saleId: string) => [...SALE_DETAIL_KEY, saleId] as const,
}

// ── Page data (sales list — server-paginated, no FY discovery gate) ─────────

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
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<SaleRow>>(salesListPath(fy, search, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Sale detail (route-ID-first — no FY discovery, no prerequisite list) ─────

export async function fetchSaleDetail(saleId: string, signal?: AbortSignal): Promise<SaleDetail> {
  // Route-ID-first: the sale's own row owns its FY — no `?fy=` needed and no
  // prerequisite list request. One compact metadata request.
  const body = await apiFetch<SaleDetailResponse>(saleDetailPath(saleId), { signal })
  return saleDetailFromBody(body)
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

/**
 * Cached editable representation for the sale editor — fetched from the
 * route ID (the sale's own row owns its FY; no FY discovery gate). The
 * EDIT view is the one contract that carries the line items and the
 * trade-ins (the compact detail deliberately omits them); normalized to
 * `SaleEditDetail`, with a separate cache key so the editor never serves
 * a stale detail payload (and vice versa).
 */
export function useSaleEditView(saleId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['sale-edit', saleId ?? ''],
    enabled: !!saleId && enabled,
    queryFn: async ({ signal }) => {
      const body = await apiFetch<SaleEditViewResponse>(saleEditViewPath(saleId!), { signal })
      return saleEditViewFromBody(body)
    },
  })
}
