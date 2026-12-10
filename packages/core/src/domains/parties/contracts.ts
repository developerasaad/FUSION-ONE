// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — parties domain contracts (shared core).
 *
 * The canonical wire types, request-body types, endpoint identities and pure
 * derivations of the parties domain: the GLOBAL party directory (a party is
 * a global entity — never FY-scoped; the list request carries no `fy` and
 * the response carries no `fy` echo), the ranked party search behind the
 * combobox, the narrow per-id detail read, the FY-scoped per-party ledger
 * (the server-side dues projection), and the party-scoped invoice history
 * lists (which reuse the canonical sales/purchases register endpoints with
 * a `party_id` filter).
 *
 * The cross-FY OUTSTANDING position is served by the ledger rows themselves:
 * `sales_due`/`purchases_due` are the CURRENT cross-FY dues (an old unpaid
 * invoice stays due — and collectible — in every year view until settled),
 * so the parties domain has no separate outstanding endpoint to extract.
 * The store-level outstanding headline belongs to the dashboard summary
 * fold (a later batch); the ['outstanding'] invalidation family covers it.
 *
 * Party documents (`/api/parties/{id}/documents…` — metadata, upload,
 * replace, archive, encrypted preview/download) are deliberately NOT part
 * of this module: they extract with the party-documents domain in batch 5,
 * keeping this file to the directory/ledger/detail wire surface.
 *
 * The `Party` type moved here from web/src/features/types/common.ts; every
 * other symbol moved here from web/src/features/parties/api.ts, and the
 * party create/edit body from web/src/components/parties/PartyFormModal.tsx
 * (unified application milestone 2, batch 4b). Web re-exports keep existing
 * consumer paths stable during the staged migration; the web modules keep
 * only the TanStack hooks, the apiFetch bindings and the web-specific
 * not-found error semantics.
 */

import { SALES_PATH } from '../sales/contracts'
import { PURCHASES_PATH } from '../purchases/contracts'
import type { PaginatedResponse } from '../../query/pagination'

// ── Wire types ──────────────────────────────────────────────────────────────

/**
 * The application's party shape — the canonical projection of a directory
 * row (nullable wire columns settle to undefined optionals). Moved from
 * web/src/features/types/common.ts; `balance`/`gstin` are tolerated legacy
 * optionals kept for path stability.
 */
export interface Party {
  id: string
  name: string
  number?: string
  address?: string
  gstin?: string
  balance?: number
}

/** One /api/parties row (the Go API's canonical party shape). */
export interface PartyApiRow {
  id: string
  name: string
  number: string | null
  address: string | null
  created_at: string
}

/**
 * The /api/parties response — the GLOBAL party directory. It carries NO
 * `fy` echo (a party is a global entity, never FY-scoped). Expressed as
 * `Omit<PaginatedResponse<PartyApiRow>, 'fy'>` so the shared envelope's
 * shape stays the source of truth.
 */
export type PartiesDirectoryPage = Omit<PaginatedResponse<PartyApiRow>, 'fy'>

/** One /api/parties/{id} response body — the `{ party }` envelope. The
 *  party is null when the id is unknown (the historical maybeSingle
 *  semantics the web binding maps to its PARTY_NOT_FOUND handling). */
export interface PartyDetailResponse {
  party: PartyApiRow | null
}

/**
 * One /api/parties row as the POST (create) and PUT (update) endpoints
 * return it — the same `{ party }` envelope with the party always present.
 */
export interface PartySaveResponse {
  party: PartyApiRow
}

// ── Party create / edit (the one party save input) ──────────────────────────

/**
 * The POST /api/parties and PUT /api/parties/{id} request body — the SAME
 * field set for create and edit (the Go API's single party save input): the
 * canonical +91XXXXXXXXXX phone form and the trimmed address string. An
 * EMPTY address is the explicit clear: the update sets the stored address
 * to NULL, exactly like the empty phone (the server distinguishes
 * "unchanged" from "clear to NULL" per field; the forms send the field
 * set always, never null — a null/omitted field means "unchanged" on
 * update).
 */
export interface PartyInput {
  name: string
  number: string
  address: string | null
}

// ── Party ledger (FY-scoped, server-paginated) ──────────────────────────────

/** One /api/parties/ledger row — the server-side projection of one party's
 *  period totals (the resolved FY) and cross-FY dues. */
export interface PartyLedgerApiRow {
  party_id: string
  sales_total: number
  sales_due: number
  purchases_total: number
  purchases_due: number
}

/** The application's per-party ledger totals (the legacy fold's value
 *  shape, derived from the paginated ledger rows). */
export interface PartyLedgerTotals {
  partyId: string
  salesTotal: number
  salesDue: number
  purchasesTotal: number
  purchasesDue: number
}

/**
 * The /api/parties/ledger response — the FY-scoped paginated ledger. It
 * echoes the resolved FY (the standard PaginatedResponse<PartyLedgerApiRow>
 * shape with the `fy` field).
 */
export type PartiesLedgerPage = PaginatedResponse<PartyLedgerApiRow>

// ── Party search (the combobox directory — ranked, bounded, offset-paged) ───

/** Only the fields the combobox needs: display, search, identification. */
export interface PartyOptionRow {
  id: string
  name: string
  number: string | null
}

/** One /api/parties/search result row (the ranked canonical search). */
export interface PartySearchApiRow {
  id: string
  name: string
  number: string | null
  address: string | null
  rank: number
}

/** The /api/parties/search response body — one ranked page plus the exact
 *  total count alongside it. */
export interface PartySearchResponse {
  rows: PartySearchApiRow[]
  total_count: number
}

// ── Party-scoped invoice history (the detail page's tab lists) ───────────────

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

/**
 * The raw party-scoped, FY-scoped document rows the invoice lists derive
 * from (the canonical `/api/sales` + `/api/purchases` list row shapes —
 * only the columns the party detail lists render).
 */
export interface PartyInvoiceSaleApiRow {
  id: string
  bill_number: string
  date: string
  final_total: number
  due: number
  status: string
}

export interface PartyInvoicePurchaseApiRow {
  id: string
  bill_number: string
  date: string
  total: number
  due: number
  status: string
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (directory) / POST (create) — the parties base endpoint. */
export const PARTIES_PATH = '/api/parties'

/** The page size of the bounded, server-paginated party directory. */
export const PARTIES_PAGE_SIZE = 25

/**
 * Build the party-directory request URL. Parameter order is part of the
 * contract: search (server-side search text, omitted when empty), cursor
 * (the keyset cursor, omitted on the first page), limit (always the
 * canonical page size). NO `fy` parameter — a party is a global entity.
 */
export function partiesListPath(search: string, cursor: string): string {
  const params = new URLSearchParams()
  if (search) params.set('search', search)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(PARTIES_PAGE_SIZE))
  return `${PARTIES_PATH}?${params.toString()}`
}

/** GET (detail, the `{ party }` envelope) / PUT (edit) — one party's
 *  route-ID-first endpoint (§43: the narrow per-id read, never the whole
 *  directory). */
export function partyDetailPath(partyId: string): string {
  return `${PARTIES_PATH}/${encodeURIComponent(partyId)}`
}

/** GET — the FY-scoped per-party ledger (the server-side dues fold). */
export const PARTIES_LEDGER_PATH = '/api/parties/ledger'

/** The page size of the bounded, server-paginated party ledger. */
export const PARTIES_LEDGER_PAGE_SIZE = 25

/**
 * Build the party-ledger request URL. Parameter order is part of the
 * contract: fy (the explicit historical FY, omitted for normal operation —
 * the backend resolves the open year), cursor (the keyset cursor, omitted
 * on the first page), limit (always the canonical page size).
 */
export function partiesLedgerPath(fy: string | null, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(PARTIES_LEDGER_PAGE_SIZE))
  return `${PARTIES_LEDGER_PATH}?${params.toString()}`
}

/** GET — the ranked party search (phone-canonical, space-normalized, tiered
 *  relevance: exact phone > name > tokens > substring > fuzzy). */
export const PARTIES_SEARCH_PATH = '/api/parties/search'

/** Page size for the combobox directory (a comfortable dropdown viewport). */
export const PARTY_OPTIONS_PAGE_SIZE = 20

/**
 * Build the party-search request URL — the offset-paged combobox read (NOT
 * keyset): q (ALWAYS present — the empty query is browse mode, a
 * name-ordered directory), limit (always the canonical options page size),
 * offset (the page index times the page size).
 */
export function partiesSearchPath(q: string, page: number): string {
  const params = new URLSearchParams({
    q,
    limit: String(PARTY_OPTIONS_PAGE_SIZE),
    offset: String(page * PARTY_OPTIONS_PAGE_SIZE),
  })
  return `${PARTIES_SEARCH_PATH}?${params.toString()}`
}

/** The page size for the party detail invoice lists (matches the app's
 *  list density). */
export const PARTY_PAGE_SIZE = 10

/**
 * Build one party's sales-history request URL — the canonical `/api/sales`
 * register endpoint reused with the `party_id` filter (the SAME paginated
 * `{ items, page, fy }` contract the working list pages use; the backend
 * orders rows date desc, bill_number desc). Parameter order is part of the
 * contract: fy (the explicit historical FY, omitted for normal operation),
 * party_id (always present), cursor (omitted on the first page), limit
 * (always the canonical page size).
 */
export function partySalesPath(partyId: string, fy: string | null, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  params.set('party_id', partyId)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(PARTY_PAGE_SIZE))
  return `${SALES_PATH}?${params.toString()}`
}

/**
 * Build one party's purchases-history request URL — the canonical
 * `/api/purchases` register endpoint reused with the `party_id` filter.
 * Same parameter order as the sales variant.
 */
export function partyPurchasesPath(partyId: string, fy: string | null, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  params.set('party_id', partyId)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(PARTY_PAGE_SIZE))
  return `${PURCHASES_PATH}?${params.toString()}`
}

// ── Pure response derivations ───────────────────────────────────────────────

/**
 * Map an API row to the application's `Party` shape — the ONE canonical
 * derivation (nullable display columns settle to undefined optionals), so
 * no application target re-implements it.
 */
export function toParty(row: PartyApiRow): Party {
  return {
    id: row.id,
    name: row.name,
    number: row.number ?? undefined,
    address: row.address ?? undefined,
  }
}

/**
 * Derive the party payload from the detail response body — the ONE
 * canonical derivation (missing row → null), so no application target
 * re-implements the `?? null` boundary. The web binding layers its
 * PARTY_NOT_FOUND error semantics on top of this read.
 */
export function partyFromBody(body: PartyDetailResponse): PartyApiRow | null {
  return body.party ?? null
}

/**
 * Map one ledger API row to the application's `PartyLedgerTotals` shape —
 * the ONE canonical derivation of the legacy fold's value shape.
 */
export function toLedgerTotals(row: PartyLedgerApiRow): PartyLedgerTotals {
  return {
    partyId: row.party_id,
    salesTotal: row.sales_total,
    salesDue: row.sales_due,
    purchasesTotal: row.purchases_total,
    purchasesDue: row.purchases_due,
  }
}

/**
 * Project a party row (search result or detail row) to the combobox's
 * narrow option shape — the ONE canonical derivation, so no application
 * target re-implements the three-field projection.
 */
export function toPartyOption(row: { id: string; name: string; number: string | null }): PartyOptionRow {
  return { id: row.id, name: row.name, number: row.number }
}

/**
 * Project a raw party-scoped sales row to the narrow view shape the party
 * detail's sales tab renders — the ONE canonical derivation (the server's
 * string status settles to the row's lifecycle vocabulary).
 */
export function toPartySaleRow(row: PartyInvoiceSaleApiRow): PartySaleRow {
  return {
    id: row.id,
    bill_number: row.bill_number,
    date: row.date,
    final_total: row.final_total,
    due: row.due,
    status: row.status as PartySaleRow['status'],
  }
}

/**
 * Project a raw party-scoped purchase row to the narrow view shape the
 * party detail's purchases tab renders — the ONE canonical derivation.
 */
export function toPartyPurchaseRow(row: PartyInvoicePurchaseApiRow): PartyPurchaseRow {
  return {
    id: row.id,
    bill_number: row.bill_number,
    date: row.date,
    total: row.total,
    due: row.due,
    status: row.status as PartyPurchaseRow['status'],
  }
}

// The paginated register envelope is re-exported beside the domain it
// belongs to so domain consumers can import the whole parties wire surface
// from one place.
export type { PaginatedResponse }
