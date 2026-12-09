// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { DocumentVersionRef, PaginatedResponse } from '@fusion-one/core'

// The canonical document-version contract (the backend-issued client
// PDF-cache validator) moved to @fusion-one/core (documents/contracts.ts);
// re-exported here so existing consumer import paths stay stable during the
// staged migration.
export type { DocumentVersionRef } from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const proformasKeys = {
  /** The paginated proformas list. Keyed by the explicit historical FY
   *  (null for normal operation — the backend resolves the open year) +
   *  the server search text. Cursor state lives inside the infinite query. */
  page: (fy: string | null, search: string) => ['proformas-page', { fy, search }] as const,
  detail: (id: string) => ['proforma-detail', id] as const,
}

// ── Types ───────────────────────────────────────────────────────────────────

export interface ProformaRow {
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
  status: 'active' | 'converted' | 'void'
}

/** A quoted line: either a REAL in-stock Inventory Item quoted at a
 *  snapshot price, or a legacy free-text line (historical truth). */
export interface ProformaItemRow {
  id: string
  description: string | null
  qty: number
  rate: number
  discount: number
  value: number
  inventory_item_id: string | null
  inventory_items?: {
    id: string
    brand: string | null
    model: string | null
    imei: string | null
    ram_rom: string | null
    color: string | null
    base_selling_price: number | null
    status: 'in_stock' | 'sold'
  } | null
}

export interface ProformaDetail {
  proforma: (ProformaRow & { parties?: { id?: string; name: string | null; number: string | null; address: string | null } | null }) | null
  document: DocumentVersionRef | null
  convertedSale: { id: string; bill_number: string; status: string } | null
  items: ProformaItemRow[]
  tradeIns: Array<{
    id: string
    description: string
    qty: number | null
    rate: number
    value: number
  }>
  store: Record<string, unknown> | null
}

// ── Page data (proformas list — server-paginated, no FY discovery gate) ─────

/** The page size for the proformas list. */
const PROFORMAS_PAGE_SIZE = 25

/**
 * useProformasPage — the bounded, server-paginated proformas list.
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
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      if (search) params.set('search', search)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(PROFORMAS_PAGE_SIZE))
      return apiFetch<PaginatedResponse<ProformaRow>>(`/api/proformas?${params.toString()}`, { signal })
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Proforma detail (route-ID-first — no FY discovery, no prerequisite list) ─

/** The /api/proformas/{id} body (the server names the proposed trade-in
 *  array `trade_ins`; the app's detail shape keeps `tradeIns`). */
interface ProformaDetailApi {
  proforma: ProformaDetail['proforma']
  items: ProformaDetail['items']
  trade_ins: ProformaDetail['tradeIns']
  /** The sale this quotation was converted into (null while unconverted) —
   * the narrow server-side lifecycle link (§43; replaces the client-side
   * full-FY sales scan). */
  converted_sale: { id: string; bill_number: string; status: string } | null
  store: Record<string, unknown> | null
  document: DocumentVersionRef | null
}

export async function fetchProformaDetail(id: string, signal?: AbortSignal): Promise<ProformaDetail> {
  // One request: the quotation with its party embed, the quoted lines with
  // their inventory embeds, the proposed trade-ins, and the raw store row
  // (the old page's four parallel fetches, collapsed server-side).
  const body = await apiFetch<ProformaDetailApi>(`/api/proformas/${id}`, { signal })
  return {
    proforma: body.proforma,
    items: body.items,
    tradeIns: body.trade_ins,
    convertedSale: body.converted_sale ?? null,
    store: body.store,
    document: body.document ?? null,
  }
}

export function useProformaDetail(id: string | null) {
  return useQuery({
    queryKey: proformasKeys.detail(id ?? ''),
    enabled: !!id,
    queryFn: ({ signal }) => fetchProformaDetail(id!, signal),
  })
}

// ── Proforma edit view (route-ID-first — the editable representation) ────────

/** The /api/proformas/{id}/edit body — the editable representation the
 *  proforma editor consumes (same shape as the detail view; the backend
 *  derives the FY from the proforma row, so no `?fy=` and no FY discovery
 *  gate). The server names the proposed trade-in array `trade_ins`; the
 *  app's edit-view shape keeps `tradeIns`. */
interface ProformaEditViewApi {
  proforma: ProformaDetail['proforma']
  items: ProformaDetail['items']
  trade_ins: ProformaDetail['tradeIns']
  converted_sale: { id: string; bill_number: string; status: string } | null
  store: Record<string, unknown> | null
  document: DocumentVersionRef | null
}

/** Normalize the API body (server `trade_ins`) to the app's `ProformaDetail`
 *  shape (the editor consumes the same shape as the detail page). */
function normalizeProformaEditView(body: ProformaEditViewApi): ProformaDetail {
  return {
    proforma: body.proforma,
    items: body.items,
    tradeIns: body.trade_ins,
    convertedSale: body.converted_sale ?? null,
    store: body.store,
    document: body.document ?? null,
  }
}

/** Cached editable representation for the proforma editor — fetched from the
 *  route ID (the proforma's own row owns its FY; no FY discovery gate). Same
 *  shape as the detail view, but a separate cache key so the editor never
 *  serves a stale detail payload (and vice versa). */
export function useProformaEditView(proformaId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['proforma-edit', proformaId ?? ''],
    enabled: !!proformaId && enabled,
    queryFn: async ({ signal }) => {
      const body = await apiFetch<ProformaEditViewApi>(`/api/proformas/${proformaId!}/edit`, { signal })
      return normalizeProformaEditView(body)
    },
  })
}
