// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — proformas domain contracts (shared core).
 *
 * The canonical wire types, request-body types, endpoint identities and pure
 * derivations of the proformas domain (the commercial quotation register):
 * the paginated quotation register, the route-ID-first detail and edit
 * views, and the transactional mutations (create, edit, void). All totals
 * are computed SERVER-SIDE inside the create/update endpoints — the client
 * sends only the commercial facts. A quotation carries no money movement,
 * no inventory effects and no accounting effects until it is converted.
 *
 * The conversion restrictions are a TYPES-ONLY surface here: the status
 * lifecycle vocabulary ('active' | 'converted' | 'void') plus the detail
 * body's `converted_sale` lifecycle link. The business rules themselves
 * (only an ACTIVE quotation may be edited, voided or converted; a
 * converted quotation is permanent history) live SERVER-SIDE and are
 * re-validated transactionally on every mutation — no application target
 * re-implements them. The proforma→sale conversion WIRE types are owned by
 * the sales domain (the conversion posts to the sales create endpoint in
 * proforma mode, extracted with sales in batch 4a) and are re-exported
 * below as the proformas domain's conversion vocabulary — never
 * re-declared.
 *
 * Moved here from web/src/features/proformas/api.ts and
 * web/src/features/proformas/mutations.ts (unified application milestone 2,
 * batch 4c). Web re-exports keep existing consumer paths stable during the
 * staged migration; the web modules keep only the TanStack hooks and the
 * apiFetch/toast bindings.
 */

import type { DocumentVersionRef } from '../../documents/contracts'
import type { FinancialYear } from '../financial-year/contracts'
import type { FYContext, PaginatedResponse } from '../../query/pagination'

// ── Wire types ──────────────────────────────────────────────────────────────

/**
 * The quotation status lifecycle — the conversion-restrictions surface,
 * types only. An ACTIVE quotation is the one working state: it may be
 * edited, voided or converted. A CONVERTED quotation is permanent history
 * (its sale link rides the detail body's `converted_sale`), and a VOID
 * quotation was withdrawn with no effects. The server enforces every
 * transition authoritatively; the client renders the status and never
 * re-derives eligibility.
 */
export type ProformaStatus = 'active' | 'converted' | 'void'

/** One row of the paginated quotation register (the /api/proformas list
 *  shape). */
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
  status: ProformaStatus
}

/**
 * A quoted line: either a REAL in-stock Inventory Item quoted at a
 * snapshot price, or a legacy free-text line (historical truth).
 */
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

/** The proposed trade-in line shape shared by the edit view's `trade_ins`
 *  array and the normalized `tradeIns`. */
export interface ProformaTradeInRow {
  id: string
  description: string
  qty: number | null
  rate: number
  value: number
}

/** The sale a quotation was converted into — the narrow server-side
 * lifecycle link (the detail body's `converted_sale`; null while
 * unconverted). */
export interface ProformaConvertedSaleLink {
  id: string
  bill_number: string
  status: string
}

/** The compact view's quoted-line / proposed-trade-in COUNTS — the
 * read-only surface's honest presentation data (the per-line rows
 * deliberately do NOT travel on the compact view). */
export interface ProformaCounts {
  items: number
  trade_ins: number
}

/** ProformaActions — the AUTHORITATIVE quotation action surface the server
 * computes from the quotation's status, its financial-year state and the
 * business invariants (presentation only — every action endpoint
 * independently revalidates; never client-side eligibility reasoning).
 * Corrected against the live Go contract (sales.ProformaActions). */
export interface ProformaActions {
  convert: boolean
  edit: boolean
  void: boolean
}

/**
 * The application's normalized quotation detail — the COMPACT read-only
 * view (the Go sales.ProformaView wire shape, verified against the live
 * API 2026-12-10): the quotation row, the quoted-line / proposed-trade-in
 * COUNTS, the AUTHORITATIVE action capabilities, the converted-sale
 * lifecycle link, the record's own FY context and the document-version
 * presence. The per-line device rows deliberately NEVER travel on this
 * view — the editable representation (GET /api/proformas/{id}/edit) is
 * the one view that carries them.
 */
export interface ProformaDetail {
  proforma: (ProformaRow & { parties?: { id?: string; name: string | null; number: string | null; address: string | null } | null }) | null
  counts: ProformaCounts
  actions: ProformaActions
  convertedSale: ProformaConvertedSaleLink | null
  fy: FYContext
  document: DocumentVersionRef | null
}

/**
 * The GET /api/proformas/{id} response body — the compact read-only
 * quotation detail view (the Go sales.ProformaView wire shape, verified
 * against the live API 2026-12-10: `{proforma, counts, actions,
 * converted_sale, fy, document}` and NOTHING else — no items array, no
 * trade_ins array, no store row).
 */
export interface ProformaDetailResponse {
  proforma: ProformaDetail['proforma']
  counts: ProformaCounts
  actions: ProformaActions
  /** The sale this quotation was converted into (null while unconverted) —
   *  the narrow server-side lifecycle link (§43; replaces the client-side
   *  full-FY sales scan). */
  converted_sale: ProformaConvertedSaleLink | null
  fy: FYContext
  document: DocumentVersionRef | null
}

/**
 * The GET /api/proformas/{id}/edit response body — the COMPLETE editable
 * quotation representation (the Go sales.ProformaEditView wire shape,
 * verified against the live API 2026-12-10: `{proforma, items, trade_ins,
 * fy}` and NOTHING else — no counts, no actions, no converted_sale, no
 * document, no store row). The editor and the conversion flow consume
 * THIS view; the backend derives the FY from the quotation row, so no
 * `?fy=` and no FY discovery gate.
 */
export interface ProformaEditViewResponse {
  proforma: ProformaDetail['proforma']
  items: ProformaItemRow[]
  trade_ins: ProformaEditable['tradeIns']
  fy: FYContext
}

/**
 * The application's normalized EDITABLE quotation representation — the
 * one view that carries the full quoted lines (with their device embeds)
 * and the proposed trade-ins. The editor seeds its drafts from this and
 * the conversion flow builds its fulfillment mapping from it; the save
 * gate holds submission until this representation has LOADED (a compact
 * detail alone can never initialize a draft — the data-loss guard).
 */
export interface ProformaEditable {
  proforma: NonNullable<ProformaDetail['proforma']>
  items: ProformaItemRow[]
  tradeIns: ProformaTradeInRow[]
  fy: FYContext
}

// ── Create a quotation (counter + invoice + lines + proposed trade-ins) ─────

/** A quoted line: a real in-stock Inventory Item + the quoted price
 *  (the snapshot the quotation preserves). */
export interface ProformaQuoteItem {
  inventory_item_id: string
  rate: number
}

/**
 * A PROPOSED trade-in: a free-text commercial proposal. No inventory
 * identity exists until the device is actually received at conversion.
 */
export interface ProformaProposedTradeIn {
  description: string
  qty: number | null
  rate: number
}

export interface CreateProformaParams {
  partyId: string
  date: string
  discount: number
  /**
   * The financial year the quotation posts into. Absent in the new
   * architecture (the backend resolves the single open year itself); callers
   * that still resolve an explicit open year may pass it for legacy parity.
   */
  financialYear?: FinancialYear
  items: ProformaQuoteItem[]
  tradeIns: ProformaProposedTradeIn[]
}

/** The application-side create result (the snake_case response normalized
 *  to the established camelCase shape). */
export interface CreateProformaResult {
  proformaId: string
  billNumber: string
}

/** The POST /api/proformas response body (create quotation). */
export interface CreateProformaResponse {
  proforma_id: string
  bill_number: string
}

/**
 * The POST /api/proformas request body (create quotation). No
 * `financial_year_id` is sent in the new architecture — the backend resolves
 * the single open year itself; the field remains an optional legacy-parity
 * carrier for callers that pass an explicit open year (the backend accepts
 * either).
 */
export interface CreateProformaRequestBody {
  party_id: string
  date: string
  discount: number
  financial_year_id?: string
  items: ProformaQuoteItem[]
  trade_ins: ProformaProposedTradeIn[]
}

// ── Edit an ACTIVE quotation (same invariants as create; the bill number ────
//    and the FY counter are preserved — a revision, not a new document) ──────

export interface UpdateProformaParams {
  proformaId: string
  partyId: string
  date: string
  discount: number
  items: ProformaQuoteItem[]
  tradeIns: ProformaProposedTradeIn[]
}

/** The PUT /api/proformas/{id} request body (edit an ACTIVE quotation).
 *  No `financial_year_id` is sent — the quotation's own row owns its FY. */
export interface UpdateProformaRequestBody {
  party_id: string
  date: string
  discount: number
  items: ProformaQuoteItem[]
  trade_ins: ProformaProposedTradeIn[]
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (list) / POST (create) — the quotation register base endpoint. */
export const PROFORMAS_PATH = '/api/proformas'

/** The page size of the bounded, server-paginated quotation register. */
export const PROFORMAS_PAGE_SIZE = 25

/**
 * Build the quotation-register request URL. Parameter order is part of the
 * contract: fy (the explicit historical FY, omitted for normal operation —
 * the backend resolves the open year), search (server-side search text,
 * omitted when empty), cursor (the keyset cursor, omitted on the first
 * page), limit (always the canonical page size).
 */
export function proformasListPath(fy: string | null, search: string, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  if (search) params.set('search', search)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(PROFORMAS_PAGE_SIZE))
  return `${PROFORMAS_PATH}?${params.toString()}`
}

/** GET (detail) / PUT (edit) — the route-ID-first quotation endpoint (the
 *  id interpolates verbatim, exactly like the previous inline
 *  construction). */
export function proformaDetailPath(proformaId: string): string {
  return `${PROFORMAS_PATH}/${proformaId}`
}

/** GET — the quotation's editable representation (the editor's view). */
export function proformaEditViewPath(proformaId: string): string {
  return `${PROFORMAS_PATH}/${proformaId}/edit`
}

/** POST — void an ACTIVE quotation (status-only; no inventory / payment /
 *  accounting effects). */
export function proformaVoidPath(proformaId: string): string {
  return `${PROFORMAS_PATH}/${proformaId}/void`
}

// ── Pure response derivations ───────────────────────────────────────────────

/**
 * Normalize the COMPACT quotation detail response to the application's
 * `ProformaDetail` — the ONE canonical derivation (server `converted_sale`
 * → `convertedSale`; a missing lifecycle link or document settles to
 * null), so no application target re-implements it. The counts and the
 * authoritative actions pass through as the read-only surface's data; the
 * per-line device rows are NOT on this view (the edit view carries them).
 */
export function proformaDetailFromBody(body: ProformaDetailResponse): ProformaDetail {
  return {
    proforma: body.proforma,
    counts: body.counts,
    actions: body.actions,
    convertedSale: body.converted_sale ?? null,
    fy: body.fy,
    document: body.document ?? null,
  }
}

/**
 * Normalize the EDITABLE quotation representation to the application's
 * `ProformaEditable` — the one view that carries the full quoted lines
 * and the proposed trade-ins (server `trade_ins` → `tradeIns`). The editor
 * and the conversion flow consume ONLY this representation; a compact
 * detail body is not accepted here by construction (the wire types carry
 * the split — a detail body has no `items` array to seed a draft from).
 */
export function proformaEditViewFromBody(body: ProformaEditViewResponse): ProformaEditable {
  return {
    proforma: body.proforma!,
    items: body.items,
    tradeIns: body.trade_ins,
    fy: body.fy,
  }
}

// The proforma→sale conversion is ONE atomic operation of the SALES create
// endpoint in proforma mode (POST /api/sales with `proforma_id`): the
// commercial content (party, quoted items, quoted prices, discount) comes
// from the DATABASE and the client supplies only the conversion-time
// decisions. The conversion wire types are owned by the sales domain
// (extracted in batch 4a) and are re-exported here as the proformas domain's
// conversion vocabulary — never re-declared.
export type {
  ConvertProformaFulfillment,
  ConvertProformaParams,
  ConvertProformaRequestBody,
  CreateTradeIn,
} from '../sales/contracts'

// The paginated register envelope is re-exported beside the domain it
// belongs to so domain consumers can import the whole proformas wire
// surface from one place.
export type { PaginatedResponse }
