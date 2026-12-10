// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * proformas/api.ts — the quotation register + detail/edit queries (MOBILE
 * PLATFORM BINDING).
 *
 * Route-ID-first reads: the quotation's own row owns its FY, so no read
 * needs a prior FY discovery request (the backend resolves the open year
 * itself for the register and derives the year from the quotation row for
 * the detail/edit reads). The canonical wire types, endpoint identities +
 * path builders, the register page size and the pure detail derivation live
 * in @fusion-one/core (domains/proformas/contracts.ts) and are shared with
 * the web target; the hooks below are the Expo application's TanStack
 * bindings only.
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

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
  type ProformaEditable,
  type ProformaEditViewResponse,
  type ProformaRow,
} from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const proformasKeys = {
  /** The paginated quotation list. Keyed by the explicit historical FY
   *  (null for normal operation — the backend resolves the open year) +
   *  the server search text. Cursor state lives inside the infinite
   *  query. */
  page: (fy: string | null, search: string) => [...PROFORMAS_PAGE_KEY, { fy, search }] as const,
  /** One quotation's detail (the route-ID-first read). */
  detail: (proformaId: string) => [...PROFORMA_DETAIL_KEY, proformaId] as const,
  /** The editor's editable representation — a SEPARATE cache key (the same
   *  wire shape as the detail, so the editor never serves a stale detail
   *  payload and vice versa; the ['proforma-edit'] prefix mirrors the web
   *  binding's key). */
  edit: (proformaId: string) => ['proforma-edit', proformaId] as const,
}

// ── The register (server-paginated, no FY discovery gate) ───────────────────

/**
 * useProformasPage — the bounded, server-paginated quotation list (page
 * size 25, the core's PROFORMAS_PAGE_SIZE).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself). `search` is the server-side
 * search text. Cursor pagination is handled by TanStack infinite query;
 * the shared use-list-pagination hook derives the list state.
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

// ── The detail (route-ID-first — no FY discovery, no prerequisite list) ──────

/** One quotation detail read — the COMPACT read-only view (the Go
 *  sales.ProformaView wire shape: counts + the authoritative actions —
 *  no per-line rows) normalized through the core's ONE canonical
 *  derivation. */
export async function fetchProformaDetail(
  proformaId: string,
  signal?: AbortSignal,
): Promise<ProformaDetail> {
  const body = await apiFetch<ProformaDetailResponse>(proformaDetailPath(proformaId), { signal })
  return proformaDetailFromBody(body)
}

/** Cached quotation detail — consumed by the detail screen (and the
 *  conversion editor's terms panel). */
export function useProformaDetail(proformaId: string | null, enabled = true) {
  return useQuery({
    queryKey: proformasKeys.detail(proformaId ?? ''),
    enabled: !!proformaId && enabled,
    queryFn: ({ signal }) => fetchProformaDetail(proformaId!, signal),
  })
}

// ── The edit view (the editor's editable representation) ────────────────────

/** Cached editable representation for the proforma editor and the
 * conversion flow — fetched from the route ID (the quotation's own row
 * owns its FY; no FY discovery gate) over GET /api/proformas/{id}/edit
 * (the Go sales.ProformaEditView wire shape: `{proforma, items,
 * trade_ins, fy}` — the one view that carries the full quoted lines and
 * proposed trade-ins). A separate cache key so the editor never serves a
 * stale detail payload (and vice versa); the editor's save gate holds
 * submission until this representation has LOADED — a compact detail
 * alone can never initialize a draft. The same contract as the web
 * binding.
 */
export function useProformaEditView(proformaId: string | null, enabled = true) {
  return useQuery({
    queryKey: proformasKeys.edit(proformaId ?? ''),
    enabled: !!proformaId && enabled,
    queryFn: async ({ signal }) => {
      const body = await apiFetch<ProformaEditViewResponse>(proformaEditViewPath(proformaId!), { signal })
      return proformaEditViewFromBody(body)
    },
  })
}
