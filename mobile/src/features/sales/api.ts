// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * sales/api.ts — the sales register + detail queries (MOBILE PLATFORM
 * BINDING).
 *
 * Route-ID-first reads: the sale's own row owns its FY, so no read needs a
 * prior FY discovery request (the backend resolves the open year itself and
 * echoes the resolved FYContext in every FY-scoped response). The
 * canonical wire types, endpoint identities + path builders, the register
 * page size and the pure detail derivation live in @fusion-one/core
 * (domains/sales/contracts.ts) and are shared with the web target; the
 * hooks below are the Expo application's TanStack bindings only.
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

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
  type SaleEditDetail,
  type SaleEditViewResponse,
  type SaleRow,
} from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const salesKeys = {
  /** The paginated sales register. Keyed by the explicit historical FY
   *  (null for normal operation — the backend resolves the open year) +
   *  the server search text. Cursor state lives inside the infinite
   *  query. */
  page: (fy: string | null, search: string) => [...SALES_PAGE_KEY, { fy, search }] as const,
  detail: (saleId: string) => [...SALE_DETAIL_KEY, saleId] as const,
  /** The EDITABLE representation (GET /api/sales/{id}/edit) — the same
   *  wire shape as the detail but a SEPARATE cache family (the web
   *  binding's ['sale-edit'] identity): the editor never serves a stale
   *  detail payload and vice versa. User-scoped like every business read. */
  edit: (saleId: string) => ['sale-edit', saleId] as const,
}

// ── Register (server-paginated, no FY discovery gate) ───────────────────────

/**
 * useSalesPage — the bounded, server-paginated sales register (page size
 * 25, the core's SALES_PAGE_SIZE).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself). `search` is the server-side
 * search text. Cursor pagination is handled by TanStack infinite query;
 * the shared use-list-pagination hook derives the list state.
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

/** One sale detail read — the compact metadata request, normalized through
 *  the core's ONE canonical derivation. */
export async function fetchSaleDetail(saleId: string, signal?: AbortSignal): Promise<SaleDetail> {
  const body = await apiFetch<SaleDetailResponse>(saleDetailPath(saleId), { signal })
  return saleDetailFromBody(body)
}

/** Cached sale detail — consumed by the detail screen. */
export function useSaleDetail(saleId: string | null, enabled = true) {
  return useQuery({
    queryKey: salesKeys.detail(saleId ?? ''),
    enabled: !!saleId && enabled,
    queryFn: ({ signal }) => fetchSaleDetail(saleId!, signal),
  })
}

// ── Sale edit view (the editor's editable representation) ──────────────────

/** One sale edit-view read — the dedicated editable representation
 *  (items with prices + trade-in credits), normalized through the core's
 *  ONE canonical derivation (the web binding's useSaleEditView mirror). */
export async function fetchSaleEditView(
  saleId: string,
  signal?: AbortSignal,
): Promise<SaleEditDetail> {
  const body = await apiFetch<SaleEditViewResponse>(saleEditViewPath(saleId), { signal })
  return saleEditViewFromBody(body)
}

/** Cached sale edit view — consumed by the edit screen. */
export function useSaleEditView(saleId: string | null, enabled = true) {
  return useQuery({
    queryKey: salesKeys.edit(saleId ?? ''),
    enabled: !!saleId && enabled,
    queryFn: ({ signal }) => fetchSaleEditView(saleId!, signal),
  })
}
