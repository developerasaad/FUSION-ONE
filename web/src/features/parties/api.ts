// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * parties/api.ts — the party directory, ledger, combobox and detail
 * queries (WEB PLATFORM BINDING).
 *
 * Route-ID-first reads: a party is a GLOBAL entity (never FY-scoped), so
 * the directory/detail reads carry no `fy` and the response carries no
 * `fy` echo; only the ledger + the party-scoped invoice lists are
 * FY-scoped (Go resolves the open year itself and echoes the resolved
 * FYContext in those responses).
 *
 * Unified application milestone 2 (batch 4b): the canonical wire types
 * (Party, PartyApiRow, the directory/ledger/search response shapes, the
 * tab-list row projections), the endpoint identities and path builders,
 * the register page sizes and the pure response derivations moved to
 * @fusion-one/core (domains/parties/contracts.ts). This module re-exports
 * them so existing web consumer paths stay stable during the staged
 * consumer migration; the hooks below are the web query bindings only
 * (plus the web-specific PARTY_NOT_FOUND semantics of the narrow per-id
 * read).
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
  partyFromBody,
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

// Stable re-exports (canonical definitions live in @fusion-one/core):
export {
  PARTIES_LEDGER_PAGE_SIZE,
  PARTIES_PAGE_SIZE,
  PARTY_OPTIONS_PAGE_SIZE,
  PARTY_PAGE_SIZE,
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
} from '@fusion-one/core'
export type {
  PartiesDirectoryPage,
  PartiesLedgerPage,
  Party,
  PartyApiRow,
  PartyDetailResponse,
  PartyInput,
  PartyInvoicePurchaseApiRow,
  PartyInvoiceSaleApiRow,
  PartyLedgerApiRow,
  PartyLedgerTotals,
  PartyOptionRow,
  PartyPurchaseRow,
  PartySaleRow,
  PartySaveResponse,
  PartySearchApiRow,
  PartySearchResponse,
} from '@fusion-one/core'

// ── Query keys ──────────────────────────────────────────────────────────────

export const partyKeys = {
  /** The paginated, server-searched GLOBAL party directory (NOT FY-scoped —
   *  a party is a global entity). Keyed by the server search text. Cursor
   *  state lives inside the infinite query. Lives under the ['parties']
   *  prefix so invalidateParties() covers it. */
  page: (search: string) => [...PARTIES_KEY, { search }] as const,
  /** The FY-scoped party ledger (one row per party with that FY's totals
   *  + cross-FY dues). Keyed by the explicit historical FY (null for
   *  normal operation — the backend resolves the open year). */
  ledger: (fy: string | null) => [...PARTIES_LEDGER_KEY, { fy }] as const,
  /** One party's profile (the /parties/:id detail header). */
  detail: (partyId: string) => [...PARTY_DETAIL_KEY, partyId] as const,
  /** Searchable, paginated directory for the party combobox — one page of
   *  (id, name, number) per request, optionally filtered by search text.
   *  Lives under the ['parties'] prefix so invalidateParties() covers it. */
  options: (q: string) => [...PARTIES_KEY, 'options', q] as const,
  /** One party's (id, name, number) — resolves a selected id to a label. */
  option: (partyId: string) => [...PARTIES_KEY, 'option', partyId] as const,
  /** One party's accumulated sales list — scoped by party and working FY
   *  (the prefix ['party-sales'] stays covered by invalidateSales). */
  sales: (partyId: string, fyId: string) => [...PARTY_SALES_KEY, partyId, fyId] as const,
  /** One party's accumulated purchases list — scoped by party and working FY
   *  (the prefix ['party-purchases'] stays covered by invalidatePurchases). */
  purchases: (partyId: string, fyId: string) => [...PARTY_PURCHASES_KEY, partyId, fyId] as const,
}

// ── Party directory (GLOBAL, server-paginated, server-searched) ─────────────

/**
 * usePartiesPage — the bounded, server-paginated GLOBAL party directory.
 *
 * The party directory is NOT FY-scoped (a party is a global entity): the
 * request carries NO `fy` and the response carries NO `fy` echo. `search`
 * is the server-side search text; cursor pagination is handled by TanStack
 * infinite query; the shared `useInfiniteListPagination` derives the list
 * state. (Replaces the old `useParties` full-directory fetch + the
 * `usePartyDirectorySearch` ranked-search hook — both are now ONE paginated
 * server-side-search query.)
 */
export function usePartiesPage(search: string) {
  return useInfiniteQuery({
    queryKey: partyKeys.page(search),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PartiesDirectoryPage>(partiesListPath(search, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Party ledger (FY-scoped, server-paginated) ──────────────────────────────

/**
 * usePartiesLedger — the bounded, server-paginated FY-scoped party ledger.
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the FY
 * list merely to construct this request). Each row is ONE party's period
 * totals (sales/purchases total + due) for the resolved FY, plus the
 * cross-FY outstanding dues (an old unpaid invoice stays due — and
 * collectible — in every year view until settled). Cursor pagination is
 * handled by TanStack infinite query.
 *
 * Replaces the old single-shot fold (`Map<string, PartyLedgerTotals>`):
 * the pages are accumulated server-side; `usePartiesLedgerMap` derives the
 * same per-party keyed view from the loaded pages.
 */
export function usePartiesLedger(fy: string | null) {
  return useInfiniteQuery({
    queryKey: partyKeys.ledger(fy),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PartiesLedgerPage>(partiesLedgerPath(fy, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

/**
 * The per-party keyed view of the accumulated ledger pages — the legacy
 * `Map<string, PartyLedgerTotals>` shape, derived from the new paginated
 * ledger response. Returns the same `data`/`isLoading` contract the old
 * `usePartiesLedger` exposed so the parties page (and the detail page's
 * summary) keep their existing fold-lookup logic. Parties whose rows have
 * not yet been loaded into the accumulated pages are simply absent from
 * the Map — callers fall back to zero totals.
 *
 * `fyEcho` exposes the backend's resolved-FY echo (the first page's `fy`
 * field) so the detail page can label what it is showing (and derive
 * read-only mode) without a prior FY-discovery fetch.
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

// ── Party combobox directory (searchable + paginated) ─────────────────────

/**
 * ONE bounded, RANKED, server-side party search page — the canonical
 * /api/parties/search endpoint (phone-canonical, space-normalized, tiered
 * relevance: exact phone > name > tokens > substring > fuzzy), returning
 * the exact total count alongside each page. Empty query = browse mode
 * (name-ordered directory).
 */
async function fetchPartyOptionsPage(
  q: string,
  page: number,
  signal?: AbortSignal,
): Promise<{ rows: PartyOptionRow[]; count: number }> {
  const { rows, total_count } = await apiFetch<PartySearchResponse>(
    partiesSearchPath(q, page),
    { signal },
  )
  return {
    rows: rows.map(toPartyOption),
    count: total_count,
  }
}

/**
 * The party combobox directory — ONE bounded server page per request
 * (ranked search + exact total count), searched server-side with the
 * canonical phone-canonical, space-normalized ranking.
 *   - each fetchNextPage() asks the server for exactly the NEXT batch
 *     (never the whole table);
 *   - `placeholderData` keeps the previous results on screen while a new
 *     search loads, so typing never flickers.
 */
export function usePartyOptions(q: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: partyKeys.options(q),
    enabled,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchPartyOptionsPage(q, pageParam as number, signal),
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((total, page) => total + page.rows.length, 0)
      return loaded < lastPage.count ? allPages.length : undefined
    },
    placeholderData: previous => previous,
    staleTime: 30_000,
  })
}

/** The narrow per-id read (GET /api/parties/:id — §43): one party, not
 * the whole directory. An unknown id resolves to null (the historical
 * maybeSingle semantics); anything else propagates. */
async function fetchPartyById(partyId: string, signal?: AbortSignal): Promise<PartyApiRow | null> {
  try {
    const body = await apiFetch<PartyDetailResponse>(partyDetailPath(partyId), { signal })
    return partyFromBody(body)
  } catch (cause) {
    if ((cause as { code?: string } | null)?.code === 'PARTY_NOT_FOUND') return null
    throw cause
  }
}

/** Resolve a selected party id to its (id, name, number) for display. */
export function usePartyOption(partyId: string | undefined) {
  return useQuery({
    queryKey: partyKeys.option(partyId ?? ''),
    enabled: !!partyId,
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<PartyOptionRow | null> => {
      const row = await fetchPartyById(partyId!, signal)
      return row ? toPartyOption(row) : null
    },
  })
}

// ── Party detail (the /parties/:id read layer) ──────────────────────────────

/** One party's profile row (the /parties/:id header) — the narrow
 * per-id read (§43), never the whole directory. */
export function usePartyDetail(partyId: string) {
  return useQuery({
    queryKey: partyKeys.detail(partyId),
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<Party | null> => {
      const row = await fetchPartyById(partyId, signal)
      return row ? toParty(row) : null
    },
  })
}

/**
 * usePartyInvoices — a party's invoices as a bounded, server-paginated,
 * scroll-to-load-more list.
 *
 * The party detail's sales/purchases tabs reuse the EXISTING `/api/sales`
 * and `/api/purchases` list endpoints with a `party_id` filter — the SAME
 * canonical `{ items, page, fy }` paginated contract the working list pages
 * use (the backend orders rows date desc, bill_number desc and serves ONE
 * bounded server batch per request; the client never re-sorts, never caches
 * the whole list, and never paginates in memory). One PARTY_PAGE_SIZE batch
 * per request; cursor pagination is handled by TanStack infinite query; the
 * shared `useInfiniteListPagination` derives the list state.
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; no FY-discovery gate). `enabled`
 * gates the inactive tab — switching tabs uses the cached batches of the
 * other list without refetching them.
 *
 * The cache key lives under the `['party-sales']` / `['party-purchases']`
 * prefix so `invalidateSales()` / `invalidatePurchases()` keep the loaded
 * batches fresh after mutations. The backend's resolved-FY echo rides the
 * first page's `fy` field, so the detail page labels what it is showing
 * (and derives read-only mode for historical browsing) without a prior FY
 * fetch.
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
        ? partyKeys.sales(partyId, fy ?? '')
        : partyKeys.purchases(partyId, fy ?? ''),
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
