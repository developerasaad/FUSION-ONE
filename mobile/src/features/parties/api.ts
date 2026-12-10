// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * parties/api.ts — the party directory, ledger, combobox search, detail and
 * party-scoped invoice-list queries (MOBILE PLATFORM BINDING).
 *
 * Route-ID-first reads: a party is a GLOBAL entity (never FY-scoped), so
 * the directory/detail reads carry no `fy` and those responses carry no `fy`
 * echo; only the ledger + the party-scoped invoice lists are FY-scoped (the
 * backend resolves the open year itself and echoes the resolved FYContext
 * in those responses — `fy` stays null on mobile: no historical browse
 * context exists yet). The canonical wire types, endpoint identities + path
 * builders, the register page sizes and the pure row derivations live in
 * @fusion-one/core (domains/parties/contracts.ts) and are shared with the
 * web target; the hooks below are the Expo application's TanStack bindings
 * only (plus the PARTY_NOT_FOUND semantics of the narrow per-id read).
 */
import { useMemo } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  PARTIES_KEY,
  PARTIES_LEDGER_KEY,
  PARTY_DETAIL_KEY,
  PARTY_PURCHASES_KEY,
  PARTY_SALES_KEY,
  partiesListPath,
  partiesLedgerPath,
  partiesSearchPath,
  partyDetailPath,
  partyPurchasesPath,
  partySalesPath,
  toLedgerTotals,
  toParty,
  toPartyOption,
  toPartyPurchaseRow,
  toPartySaleRow,
  type PaginatedResponse,
  type PartiesDirectoryPage,
  type PartiesLedgerPage,
  type Party,
  type PartyApiRow,
  type PartyDetailResponse,
  type PartyInvoicePurchaseApiRow,
  type PartyInvoiceSaleApiRow,
  type PartyLedgerTotals,
  type PartyOptionRow,
  type PartyPurchaseRow,
  type PartySaleRow,
  type PartySearchResponse,
} from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const partiesKeys = {
  /** The paginated, server-searched GLOBAL party directory (NOT FY-scoped —
   *  a party is a global entity). Keyed by the server search text. Cursor
   *  state lives inside the infinite query. Lives under the ['parties']
   *  prefix so invalidateParties() covers it. */
  page: (search: string) => [...PARTIES_KEY, 'page', { search }] as const,
  /** The FY-scoped party ledger (one row per party with that FY's totals
   *  + cross-FY dues). Keyed by the explicit historical FY (null for
   *  normal operation — the backend resolves the open year). */
  ledger: (fy: string | null) => [...PARTIES_LEDGER_KEY, { fy }] as const,
  /** One party's profile (the /parties/:id detail header). */
  detail: (partyId: string) => [...PARTY_DETAIL_KEY, partyId] as const,
  /** The picker's ranked search (page 0 — the first dropdown viewport). */
  search: (q: string) => [...PARTIES_KEY, 'search', q] as const,
  /** One party's accumulated sales list — scoped by party and working FY
   *  (the prefix ['party-sales'] stays covered by invalidateSales). */
  sales: (partyId: string, fyId: string) => [...PARTY_SALES_KEY, partyId, fyId] as const,
  /** One party's accumulated purchases list — scoped by party and working
   *  FY (the prefix ['party-purchases'] stays covered by
   *  invalidatePurchases). */
  purchases: (partyId: string, fyId: string) => [...PARTY_PURCHASES_KEY, partyId, fyId] as const,
}

// ── The ranked search behind the pickers ────────────────────────────────────

/** ONE bounded, RANKED, server-side party search page (the canonical
 *  /api/parties/search endpoint: phone-canonical, space-normalized, tiered
 *  relevance). The empty query is BROWSE MODE — a name-ordered directory
 *  page — so the picker's first frame presents the directory and narrows
 *  per keystroke-pause. */
export function usePartySearch(q: string, enabled = true) {
  return useQuery({
    queryKey: partiesKeys.search(q),
    enabled,
    staleTime: 30 * 1000,
    queryFn: async ({ signal }): Promise<PartyOptionRow[]> => {
      const body = await apiFetch<PartySearchResponse>(partiesSearchPath(q, 0), { signal })
      return body.rows.map(toPartyOption)
    },
  })
}

// ── Party directory (GLOBAL, server-paginated, server-searched) ─────────────

/**
 * usePartiesPage — the bounded, server-paginated GLOBAL party directory
 * (page size 25, the core's PARTIES_PAGE_SIZE).
 *
 * The party directory is NOT FY-scoped (a party is a global entity): the
 * request carries NO `fy` and the response carries NO `fy` echo. `search`
 * is the server-side search text; cursor pagination is handled by TanStack
 * infinite query; the shared use-list-pagination hook derives the list
 * state.
 */
export function usePartiesPage(search: string) {
  return useInfiniteQuery({
    queryKey: partiesKeys.page(search),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PartiesDirectoryPage>(partiesListPath(search, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Party ledger (FY-scoped, server-paginated) ──────────────────────────────

/** The bounded, server-paginated FY-scoped party ledger — each row is ONE
 *  party's period totals (sales/purchases total + due) for the resolved FY,
 *  plus the cross-FY outstanding dues (an old unpaid invoice stays due —
 *  and collectible — in every year view until settled). */
export function usePartiesLedger(fy: string | null) {
  return useInfiniteQuery({
    queryKey: partiesKeys.ledger(fy),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PartiesLedgerPage>(partiesLedgerPath(fy, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

/**
 * The per-party keyed view of the accumulated ledger pages — the same
 * `Map<string, PartyLedgerTotals>` shape the web binding derives. Parties
 * whose rows have not yet been loaded into the accumulated pages are simply
 * absent from the Map — callers fall back to zero totals.
 *
 * `fyEcho` exposes the backend's resolved-FY echo (the first page's `fy`
 * field) so the detail screen can label what it is showing without a prior
 * FY-discovery fetch.
 */
export function usePartiesLedgerMap(fy: string | null) {
  const query = usePartiesLedger(fy)
  const map = useMemo(() => {
    const m = new Map<string, PartyLedgerTotals>()
    for (const page of query.data?.pages ?? []) {
      for (const row of page.items) {
        m.set(row.party_id, toLedgerTotals(row))
      }
    }
    return m
  }, [query.data])
  const fyEcho = query.data?.pages[0]?.fy
  return { map, isLoading: query.isLoading, fyEcho, query }
}

// ── Party detail (the narrow per-id read, §43) ──────────────────────────────

/**
 * One party's profile row — the narrow per-id read (GET /api/parties/:id),
 * never the whole directory. An unknown id resolves to null (the historical
 * maybeSingle semantics); anything else propagates.
 */
async function fetchPartyById(partyId: string, signal?: AbortSignal): Promise<PartyApiRow | null> {
  try {
    const body = await apiFetch<PartyDetailResponse>(partyDetailPath(partyId), { signal })
    return body.party ?? null
  } catch (cause) {
    if ((cause as { code?: string } | null)?.code === 'PARTY_NOT_FOUND') return null
    throw cause
  }
}

/** One party's profile (the detail header). */
export function usePartyDetail(partyId: string | null) {
  return useQuery({
    queryKey: partiesKeys.detail(partyId ?? ''),
    enabled: !!partyId,
    staleTime: 60 * 1000,
    queryFn: async ({ signal }): Promise<Party | null> => {
      const row = await fetchPartyById(partyId!, signal)
      return row ? toParty(row) : null
    },
  })
}

// ── Party-scoped invoice history (the detail screen's tab lists) ─────────────

/**
 * usePartyInvoices — a party's invoices as a bounded, server-paginated,
 * scroll-to-load-more list (page size 10, the core's PARTY_PAGE_SIZE).
 *
 * The party detail's sales/purchases tabs reuse the EXISTING `/api/sales`
 * and `/api/purchases` list endpoints with a `party_id` filter — the SAME
 * canonical `{ items, page, fy }` paginated contract the working registers
 * use. One bounded server batch per request; cursor pagination is handled
 * by TanStack infinite query; the shared use-list-pagination hook derives
 * the list state. `enabled` gates the inactive tab — switching tabs uses
 * the cached batches of the other list without refetching them.
 */
export function usePartyInvoices(
  kind: 'sales' | 'purchases',
  partyId: string,
  fy: string | null,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey:
      kind === 'sales'
        ? partiesKeys.sales(partyId, fy ?? '')
        : partiesKeys.purchases(partyId, fy ?? ''),
    enabled,
    initialPageParam: '',
    queryFn: async ({ pageParam, signal }) => {
      const path = kind === 'sales'
        ? partySalesPath(partyId, fy, pageParam)
        : partyPurchasesPath(partyId, fy, pageParam)
      const body = await apiFetch<PaginatedResponse<PartyInvoiceSaleApiRow | PartyInvoicePurchaseApiRow>>(
        path,
        { signal },
      )
      // Project the full list row to the narrow view shape the party
      // detail lists render (the core canonical derivations).
      const items: (PartySaleRow | PartyPurchaseRow)[] = body.items.map((r) =>
        kind === 'sales'
          ? toPartySaleRow(r as PartyInvoiceSaleApiRow)
          : toPartyPurchaseRow(r as PartyInvoicePurchaseApiRow),
      )
      return { items, page: body.page, fy: body.fy }
    },
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}
