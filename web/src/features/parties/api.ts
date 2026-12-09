// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useMemo } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { Party } from '@/features/types'
import type { PaginatedResponse } from '@/features/financial-year/api'

// ── Query keys ──────────────────────────────────────────────────────────────

export const partyKeys = {
  /** The paginated, server-searched GLOBAL party directory (NOT FY-scoped —
   *  a party is a global entity). Keyed by the server search text. Cursor
   *  state lives inside the infinite query. Lives under the ['parties']
   *  prefix so invalidateParties() covers it. */
  page: (search: string) => ['parties', { search }] as const,
  /** The FY-scoped party ledger (one row per party with that FY's totals
   *  + cross-FY dues). Keyed by the explicit historical FY (null for
   *  normal operation — the backend resolves the open year). */
  ledger: (fy: string | null) => ['parties-ledger', { fy }] as const,
  /** One party's profile (the /parties/:id detail header). */
  detail: (partyId: string) => ['party-detail', partyId] as const,
  /** Searchable, paginated directory for the party combobox — one page of
   *  (id, name, number) per request, optionally filtered by search text.
   *  Lives under the ['parties'] prefix so invalidateParties() covers it. */
  options: (q: string) => ['parties', 'options', q] as const,
  /** One party's (id, name, number) — resolves a selected id to a label. */
  option: (partyId: string) => ['parties', 'option', partyId] as const,
  /** One party's accumulated sales list — scoped by party and working FY
   *  (the prefix ['party-sales'] stays covered by invalidateSales). */
  sales: (partyId: string, fyId: string) => ['party-sales', partyId, fyId] as const,
  /** One party's accumulated purchases list — scoped by party and working FY
   *  (the prefix ['party-purchases'] stays covered by invalidatePurchases). */
  purchases: (partyId: string, fyId: string) => ['party-purchases', partyId, fyId] as const,
}

// ── Party directory (GLOBAL, server-paginated, server-searched) ─────────────

/** The directory page size (matches the rest of the app's list density). */
const PARTIES_PAGE_SIZE = 25

/** One /api/parties row (the Go API's canonical party shape). */
export interface PartyApiRow {
  id: string
  name: string
  number: string | null
  address: string | null
  created_at: string
}

/** The /api/parties response — the GLOBAL party directory. It carries NO
 *  `fy` echo (a party is a global entity, never FY-scoped). Expressed as
 *  `Omit<PaginatedResponse<PartyApiRow>, 'fy'>` so the shared envelope's
 *  shape stays the source of truth. */
export type PartiesDirectoryPage = Omit<PaginatedResponse<PartyApiRow>, 'fy'>

/** Map an API row to the app's Party shape (nulls → undefined optionals). */
function toParty(row: PartyApiRow): Party {
  return {
    id: row.id,
    name: row.name,
    number: row.number ?? undefined,
    address: row.address ?? undefined,
  }
}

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
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (search) params.set('search', search)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(PARTIES_PAGE_SIZE))
      return apiFetch<PartiesDirectoryPage>(`/api/parties?${params.toString()}`, { signal })
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Party ledger (FY-scoped, server-paginated) ──────────────────────────────

/** The ledger page size (matches the rest of the app's list density). */
const PARTIES_LEDGER_PAGE_SIZE = 25

/** One /api/parties/ledger row — the server-side projection of one
 *  party's period totals (the resolved FY) and cross-FY dues. */
export interface PartyLedgerApiRow {
  party_id: string
  sales_total: number
  sales_due: number
  purchases_total: number
  purchases_due: number
}

export interface PartyLedgerTotals {
  partyId: string
  salesTotal: number
  salesDue: number
  purchasesTotal: number
  purchasesDue: number
}

/** The /api/parties/ledger response — the FY-scoped paginated ledger. It
 *  echoes the resolved FY (the standard PaginatedResponse<PartyLedgerApiRow>
 *  shape with the `fy` field). */
export type PartiesLedgerPage = PaginatedResponse<PartyLedgerApiRow>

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
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(PARTIES_LEDGER_PAGE_SIZE))
      return apiFetch<PartiesLedgerPage>(`/api/parties/ledger?${params.toString()}`, { signal })
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

/** Map one ledger API row to the app's PartyLedgerTotals shape. */
function toLedgerTotals(row: PartyLedgerApiRow): PartyLedgerTotals {
  return {
    partyId: row.party_id,
    salesTotal: row.sales_total,
    salesDue: row.sales_due,
    purchasesTotal: row.purchases_total,
    purchasesDue: row.purchases_due,
  }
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

/** Only the fields the combobox needs: display, search, identification. */
export interface PartyOptionRow {
  id: string
  name: string
  number: string | null
}

/** Page size for the combobox directory (a comfortable dropdown viewport). */
export const PARTY_OPTIONS_PAGE_SIZE = 20

/** One /api/parties/search result row (the ranked canonical search). */
interface PartySearchApiRow {
  id: string
  name: string
  number: string | null
  address: string | null
  rank: number
}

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
  const params = new URLSearchParams({
    q,
    limit: String(PARTY_OPTIONS_PAGE_SIZE),
    offset: String(page * PARTY_OPTIONS_PAGE_SIZE),
  })
  const { rows, total_count } = await apiFetch<{ rows: PartySearchApiRow[]; total_count: number }>(
    `/api/parties/search?${params.toString()}`,
    { signal },
  )
  return {
    rows: rows.map(r => ({ id: r.id, name: r.name, number: r.number })),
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
    const body = await apiFetch<{ party: PartyApiRow | null }>(
      `/api/parties/${encodeURIComponent(partyId)}`, { signal })
    return body.party ?? null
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
      return row ? { id: row.id, name: row.name, number: row.number } : null
    },
  })
}

// ── Party detail (the /parties/:id read layer) ──────────────────────────────

/** Page size for the party detail invoice lists (matches the app's list density). */
export const PARTY_PAGE_SIZE = 10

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
 * Lean per-page row shapes — only the columns the party detail lists render.
 * (The list pages own the fuller row types; this is a read view over the
 * same business data, not a second copy of it.)
 */
export interface PartySaleRow {
  id: string
  bill_number: string
  date: string
  final_total: number
  due: number
  status: 'active' | 'cancelled'
}

export interface PartyPurchaseRow {
  id: string
  bill_number: string
  date: string
  total: number
  due: number
  status: 'active' | 'cancelled'
}

/** The raw party-scoped, FY-scoped document rows the invoice lists derive
 *  from (the canonical `/api/sales` + `/api/purchases` list row shapes —
 *  only the columns the party detail lists render). */
interface PartyInvoiceSaleApiRow {
  id: string
  bill_number: string
  date: string
  final_total: number
  due: number
  status: string
}

interface PartyInvoicePurchaseApiRow {
  id: string
  bill_number: string
  date: string
  total: number
  due: number
  status: string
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
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      params.set('party_id', partyId)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(PARTY_PAGE_SIZE))
      const endpoint = kind === 'sales' ? '/api/sales' : '/api/purchases'
      const body = await apiFetch<PaginatedResponse<PartyInvoiceSaleApiRow | PartyInvoicePurchaseApiRow>>(
        `${endpoint}?${params.toString()}`,
        { signal },
      )
      // Project the full list row to the narrow view shape the party
      // detail lists render.
      const items: (PartySaleRow | PartyPurchaseRow)[] = body.items.map((r) =>
        kind === 'sales'
          ? {
              id: r.id,
              bill_number: r.bill_number,
              date: r.date,
              final_total: (r as PartyInvoiceSaleApiRow).final_total,
              due: r.due,
              status: r.status as PartySaleRow['status'],
            }
          : {
              id: r.id,
              bill_number: r.bill_number,
              date: r.date,
              total: (r as PartyInvoicePurchaseApiRow).total,
              due: r.due,
              status: r.status as PartyPurchaseRow['status'],
            },
      )
      return { items, page: body.page, fy: body.fy }
    },
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}
