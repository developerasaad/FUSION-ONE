// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — sales domain contracts (shared core).
 *
 * The canonical wire types, request-body types and endpoint identities of
 * the sales domain: the paginated sales register, the route-ID-first sale
 * detail and edit views, and the transactional mutations (create, convert
 * proforma, receive payment, update, cancel, delete, recovery bill). All
 * monetary totals are computed SERVER-SIDE inside the create/update
 * endpoints — the client sends only the commercial facts and displays its
 * own live math for UX.
 *
 * Moved here from web/src/features/sales/api.ts and
 * web/src/features/sales/mutations.ts (unified application milestone 2).
 * Web re-exports keep existing consumer paths stable during the staged
 * migration; the web modules keep only the TanStack hooks and the
 * apiFetch/toast bindings.
 */

import type { DocumentVersionRef } from '../../documents/contracts'
import type { FYContext, PaginatedResponse } from '../../query/pagination'

// ── Wire types ──────────────────────────────────────────────────────────────

/** One row of the paginated sales register (the /api/sales list shape). */
export interface SaleRow {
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
  paid: number
  due: number
  bank_account_id: string
  status: 'active' | 'cancelled'
  /** The proforma this sale was converted from (null for direct sales). */
  proforma_id?: string | null
}

/**
 * A trade-in as the domain models it: the TRANSACTIONAL relationship
 * (credit, quoted MRP) plus the received device, whose physical identity
 * lives in Inventory — the single source of truth. Documents are NOT part
 * of trade-ins; they belong exclusively to parties.
 */
export interface SaleTradeIn {
  id: string
  inventory_item_id: string
  credit_value: number
  mrp: number | null
  inventory_items?: {
    id: string
    brand: string | null
    model: string | null
    imei: string | null
    ram_rom: string | null
    color: string | null
    status: 'in_stock' | 'sold'
  } | null
}

/** SaleCounts — the aggregate counts the read-only detail surface needs
 *  for its dialogs and capability rules. The server computes them from the
 *  ONE aggregate; the full arrays stay on the editable representation
 *  only (the compact view NEVER carries them).
 *  Corrected against the live Go contract (sales.SaleCounts). */
export interface SaleCounts {
  items: number
  trade_ins: number
  trade_ins_in_stock: number
}

/** SaleActions — the AUTHORITATIVE action-capability surface the server
 *  computes from the resource state, the record's FY state, the payment
 *  state and the business invariants (presentation only — every action
 *  endpoint independently revalidates; never client-side reasoning).
 *  Corrected against the live Go contract (sales.SaleActions). */
export interface SaleActions {
  edit: boolean
  cancel: boolean
  delete: boolean
  receive_payment: boolean
  payments: boolean
  reminder: boolean
}

/** One line item of the editable representation (the sold device at its
 *  sold price, with the device embed for display). */
export interface SaleDetailItem {
  id: string
  sold_price: number
  inventory_item_id: string
  inventory_items?: {
    brand: string | null
    model: string | null
    imei: string | null
    ram_rom: string | null
    color: string | null
    base_selling_price: number | null
  } | null
}

/** The application's normalized COMPACT sale detail — the read-only view
 *  (GET /api/sales/{id}): the record, the aggregate counts, the
 *  authoritative capabilities, the record's FY context and the canonical
 *  document version. The line items and trade-ins are NOT part of this
 *  view (they live on the editable representation). */
export interface SaleDetail {
  sale: (SaleRow & { parties?: { name: string | null; number: string | null; address: string | null } | null }) | null
  counts: SaleCounts
  actions: SaleActions
  fy: FYContext
  document: DocumentVersionRef | null
}

/**
 * The GET /api/sales/{id} response body — the compact read-only detail
 *  view (the Go sales.SaleView wire shape, verified against the live API
 *  2026-12-10: `{sale, counts, actions, fy, document}` and NOTHING else).
 */
export interface SaleDetailResponse {
  sale: SaleDetail['sale']
  counts: SaleCounts
  actions: SaleActions
  fy: FYContext
  document: DocumentVersionRef | null
}

/**
 * The application's normalized EDITABLE sale representation — the editor
 *  view (GET /api/sales/{id}/edit): the record, the line items, the
 *  trade-ins (server `trade_ins` normalized to the established
 *  `tradeIns`) and the record's FY context.
 */
export interface SaleEditDetail {
  sale: SaleDetail['sale']
  items: SaleDetailItem[]
  tradeIns: SaleTradeIn[]
  fy: FYContext
}

/**
 * The GET /api/sales/{id}/edit response body — the editable representation
 *  the sale editor consumes (the Go sales.SaleEditView wire shape: the
 *  line items and trade-ins the compact detail deliberately omits; the
 *  backend derives the FY from the sale row — no `?fy=`, no FY discovery
 *  gate).
 */
export interface SaleEditViewResponse {
  sale: SaleDetail['sale']
  items: SaleDetailItem[]
  trade_ins: SaleTradeIn[]
  fy: FYContext
}

// ── Create sale (normal mode) ───────────────────────────────────────────────

export interface CreateSaleItem {
  id: string
  sold_price: string
}

export interface CreateTradeIn {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  credit_value: string
  mrp: string
}

export interface CreateSaleParams {
  partyId: string
  date: string
  selectedItems: CreateSaleItem[]
  tradeIns: CreateTradeIn[]
  discount: number
  paid: number
  bankAccountId: string
  paymentModeId: string
}

/** The application-side create result (the snake_case response normalized
 *  to the established camelCase shape). */
export interface CreateSaleResult {
  saleId: string
  billNumber: string
}

/** The POST /api/sales response body (create sale and convert-proforma). */
export interface CreateSaleResponse {
  sale_id: string
  bill_number: string
}

/** The trade-in wire payload — device/transaction facts only. Documents are
 *  NOT part of trade-ins; they belong exclusively to parties. */
export interface TradeInPayload {
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  credit_value: number
  mrp: number | null
}

/** The POST /api/sales request body (create sale). No `financial_year_id`
 *  is sent: the backend derives the single open year itself and re-validates
 *  the date against it authoritatively. */
export interface CreateSaleRequestBody {
  party_id: string
  date: string
  discount: number
  paid: number
  bank_account_id: string
  payment_mode_id: string | null
  items: Array<{ inventory_item_id: string; sold_price: number }>
  trade_ins: TradeInPayload[]
}

/**
 * Build the trade-in API payload — device/transaction facts only. The ONE
 * canonical mapping (numeric coercion; an empty quoted MRP settles to null),
 * so no application target re-implements it.
 */
export function buildTradeInPayload(tradeIns: CreateTradeIn[]): TradeInPayload[] {
  return tradeIns.map((ti) => ({
    brand: ti.brand,
    model: ti.model,
    imei: ti.imei,
    ram_rom: ti.ram_rom,
    color: ti.color,
    credit_value: Number(ti.credit_value),
    mrp: ti.mrp === '' ? null : Number(ti.mrp),
  }))
}

// ── Convert a proforma into a sale (the ONE canonical path, proforma mode) ──
//
// The commercial content (party, quoted items, quoted prices, discount)
// comes from the DATABASE — the client supplies only the conversion-time
// decisions: the fulfillment mapping for legacy free-text lines, the
// ACTUAL trade-in devices received, and the payment. Everything happens
// in one atomic server transaction.

export interface ConvertProformaFulfillment {
  proformaItemId: string
  inventoryItemId: string | null
}

export interface ConvertProformaParams {
  proformaId: string
  date: string
  items: ConvertProformaFulfillment[]
  tradeIns: CreateTradeIn[]
  paid: number
  bankAccountId: string
  paymentModeId: string | null
}

/** The POST /api/sales request body (proforma conversion). */
export interface ConvertProformaRequestBody {
  proforma_id: string
  date: string
  items: Array<{ proforma_item_id: string; inventory_item_id: string | null }>
  trade_ins: TradeInPayload[]
  paid: number
  bank_account_id: string
  payment_mode_id: string | null
}

// ── Receive payment ─────────────────────────────────────────────────────────

export interface ReceivePaymentParams {
  saleId: string
  amount: number
  date: string
  bankAccountId: string
  paymentModeId: string | null
}

/** The POST /api/sales/{id}/payments request body. */
export interface SalePaymentRequestBody {
  amount: number
  date: string
  bank_account_id: string
  payment_mode_id: string | null
}

// ── Cancel sale ─────────────────────────────────────────────────────────────

/** A resold trade-in reported by the cancel endpoint — device identity is
 *  read through Inventory by the server (single source of truth). */
export interface ResoldTradeIn {
  id: string
  sale_id: string
  inventory_item_id: string
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string | null
  credit_value: number
  mrp: number | null
  purchase_id: string | null
  status: string
}

/** The POST /api/sales/{id}/cancel response body. */
export interface CancelSaleResult {
  resold: ResoldTradeIn[]
}

// ── Update sale (canonical atomic edit — prices, date, discount) ────────────

export interface UpdateSaleParams {
  saleId: string
  date: string
  discount: number
  items: Array<{ sale_item_id: string; sold_price: number }>
}

/** The PUT /api/sales/{id} request body. */
export interface UpdateSaleRequestBody {
  date: string
  discount: number
  items: Array<{ sale_item_id: string; sold_price: number }>
}

// ── Recovery bill for a resold trade-in ─────────────────────────────────────

/** The POST /api/purchases/recovery-bills request body — creates the
 *  supplier bill that documents a resold trade-in's acquisition. */
export interface RecoveryBillRequestBody {
  sale_id: string
  trade_in_id: string
}

/** The POST /api/purchases/recovery-bills response body. */
export interface RecoveryBillResponse {
  bill_number: string
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (list) / POST (create, convert) — the sales register base endpoint. */
export const SALES_PATH = '/api/sales'

/** The page size of the bounded, server-paginated sales register. */
export const SALES_PAGE_SIZE = 25

/**
 * Build the sales-register request URL. Parameter order is part of the
 * contract: fy (the explicit historical FY, omitted for normal operation —
 * the backend resolves the open year), search (server-side search text),
 * cursor (the keyset cursor, omitted on the first page), limit (always the
 * canonical page size).
 */
export function salesListPath(fy: string | null, search: string, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  if (search) params.set('search', search)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(SALES_PAGE_SIZE))
  return `${SALES_PATH}?${params.toString()}`
}

/** GET (detail) / PUT (update) / DELETE — the route-ID-first sale endpoint. */
export function saleDetailPath(saleId: string): string {
  return `${SALES_PATH}/${saleId}`
}

/** GET — the sale's editable representation (the sale editor's view). */
export function saleEditViewPath(saleId: string): string {
  return `${SALES_PATH}/${saleId}/edit`
}

/** POST — receive a payment against a sale. */
export function salePaymentsPath(saleId: string): string {
  return `${SALES_PATH}/${saleId}/payments`
}

/** POST — cancel a sale (reports resold trade-ins). */
export function saleCancelPath(saleId: string): string {
  return `${SALES_PATH}/${saleId}/cancel`
}

/**
 * POST — create the purchase bill for a resold trade-in (the sales cancel
 * flow's recovery action; the endpoint lives under /api/purchases because
 * the bill is a supplier purchase by definition).
 */
export const PURCHASE_RECOVERY_BILLS_PATH = '/api/purchases/recovery-bills'

// ── Pure response derivations ───────────────────────────────────────────────

/**
 * Normalize the compact sale detail body to the application's
 * `SaleDetail` — the ONE canonical derivation (a missing document
 * settles to null), so no application target re-implements it.
 */
export function saleDetailFromBody(body: SaleDetailResponse): SaleDetail {
  // The compact view maps 1:1 — the counts/actions/fy fields carry the
  // read-only surface's data (the items/trade-ins arrays deliberately do
  // NOT travel on this view).
  return {
    sale: body.sale,
    counts: body.counts,
    actions: body.actions,
    fy: body.fy,
    document: body.document ?? null,
  }
}

/**
 * Normalize the editable representation — the one view that carries the
 * line items and the trade-ins (server `trade_ins` → `tradeIns`).
 */
export function saleEditViewFromBody(body: SaleEditViewResponse): SaleEditDetail {
  return {
    sale: body.sale,
    items: body.items,
    tradeIns: body.trade_ins,
    fy: body.fy,
  }
}

// The paginated register envelope is re-exported beside the domain it
// belongs to so domain consumers can import the whole sales wire surface
// from one place.
export type { PaginatedResponse }
