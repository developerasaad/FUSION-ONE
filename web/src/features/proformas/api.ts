// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * proformas/api.ts — the quotation register + detail/edit queries (WEB
 * PLATFORM BINDING).
 *
 * Route-ID-first reads: the quotation's own row owns its FY, so no read
 * needs a prior FY discovery request (Go resolves the open year itself and
 * echoes the resolved FYContext in the FY-scoped register response).
 *
 * Unified application milestone 2 (batch 4c): the canonical wire types
 * (ProformaRow, ProformaItemRow, ProformaDetail, the detail/edit response
 * bodies, the shared DocumentVersionRef), the endpoint identities and path
 * builders, the register page size and the pure detail derivation moved to
 * @fusion-one/core (domains/proformas/contracts.ts and
 * documents/contracts.ts). This module re-exports them so existing web
 * consumer paths stay stable during the staged consumer migration; the
 * hooks below are the web query bindings only.
 */
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import {
  PROFORMA_DETAIL_KEY,
  PROFORMAS_PAGE_KEY,
  proformaDetailFromBody,
  proformaDetailPath,
  proformaEditViewFromBody,
  proformaEditViewPath,
  proformasListPath,
  type PaginatedResponse,
  type ProformaDetail,
  type ProformaDetailResponse,
  type ProformaEditViewResponse,
  type ProformaRow,
} from '@fusion-one/core'

// The canonical document-version contract (the backend-issued client
// PDF-cache validator) is declared in @fusion-one/core
// (documents/contracts.ts); re-exported here so existing consumer import
// paths stay stable during the staged migration.
export type { DocumentVersionRef } from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export {
  PROFORMAS_PAGE_SIZE,
  PROFORMAS_PATH,
  proformaDetailFromBody,
  proformaDetailPath,
  proformaEditViewFromBody,
  proformaEditViewPath,
  proformasListPath,
} from '@fusion-one/core'
export type {
  ProformaActions,
  ProformaCounts,
  ProformaConvertedSaleLink,
  ProformaDetail,
  ProformaDetailResponse,
  ProformaEditable,
  ProformaEditViewResponse,
  ProformaItemRow,
  ProformaProposedTradeIn,
  ProformaQuoteItem,
  ProformaRow,
  ProformaStatus,
  ProformaTradeInRow,
} from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const proformasKeys = {
  /** The paginated quotation list. Keyed by the explicit historical FY
   *  (null for normal operation — the backend resolves the open year) +
   *  the server search text. Cursor state lives inside the infinite query. */
  page: (fy: string | null, search: string) => [...PROFORMAS_PAGE_KEY, { fy, search }] as const,
  detail: (id: string) => [...PROFORMA_DETAIL_KEY, id] as const,
}

// ── Page data (proformas list — server-paginated, no FY discovery gate) ─────

/**
 * useProformasPage — the bounded, server-paginated quotation list.
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the FY
 * list merely to construct this request). `search` is the server-side search
 * text. Cursor pagination is handled by TanStack infinite query; the shared
 * `useInfiniteListPagination` derives the list state.
 */
export function useProformasPage(fy: string | null, search: string) {
  return useInfiniteQuery({
    queryKey: proformasKeys.page(fy, search),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<ProformaRow>>(proformasListPath(fy, search, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Proforma detail (route-ID-first — no FY discovery, no prerequisite list) ─

/**
 * fetchProformaDetail — the COMPACT read-only quotation view over
 * GET /api/proformas/{id} (the Go sales.ProformaView wire shape:
 * `{proforma, counts, actions, converted_sale, fy, document}`). The
 * per-line device rows deliberately never travel on this view — the
 * editor/conversion surfaces consume the SEPARATE editable
 * representation (useProformaEditView), never this one.
 */
export async function fetchProformaDetail(id: string, signal?: AbortSignal): Promise<ProformaDetail> {
  const body = await apiFetch<ProformaDetailResponse>(proformaDetailPath(id), { signal })
  return proformaDetailFromBody(body)
}

export function useProformaDetail(id: string | null) {
  return useQuery({
    queryKey: proformasKeys.detail(id ?? ''),
    enabled: !!id,
    queryFn: ({ signal }) => fetchProformaDetail(id!, signal),
  })
}

// ── Proforma edit view (route-ID-first — the editable representation) ────────

/**
 * Cached editable representation for the proforma editor and the
 * conversion flow — fetched from the route ID (the quotation's own row
 * owns its FY; no FY discovery gate) over GET /api/proformas/{id}/edit
 * (the Go sales.ProformaEditView wire shape: `{proforma, items,
 * trade_ins, fy}` — the one view that carries the full quoted lines and
 * proposed trade-ins). A separate cache key so the editor never serves a
 * stale detail payload (and vice versa); the editor's save gate holds
 * submission until this representation has LOADED — a compact detail
 * alone can never initialize a draft.
 */
export function useProformaEditView(proformaId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['proforma-edit', proformaId ?? ''],
    enabled: !!proformaId && enabled,
    queryFn: async ({ signal }) => {
      const body = await apiFetch<ProformaEditViewResponse>(proformaEditViewPath(proformaId!), { signal })
      return proformaEditViewFromBody(body)
    },
  })
}
