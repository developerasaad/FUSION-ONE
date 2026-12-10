// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — purchases domain contracts (shared core).
 *
 * The canonical wire types, request-body types and endpoint identities of
 * the purchases domain: the paginated supplier-bill register, the
 * route-ID-first purchase detail, the purchase-eligibility set (the
 * existing-device picker behind the Inventory row action and the New
 * Purchase existing-device flow), and the transactional create/pay
 * endpoints (atomic counter + purchase + inventory + payments; the pay
 * action updates the bill, the account ledger and the counters atomically).
 *
 * Moved here from web/src/features/purchases/api.ts and
 * web/src/features/purchases/mutations.ts (unified application milestone
 * 2). Web re-exports keep existing consumer paths stable during the staged
 * migration; the web modules keep only the TanStack hooks, the apiFetch
 * bindings and the user-facing error translation.
 */

import type { DocumentVersionRef } from '../../documents/contracts'
import type { FinancialYear } from '../financial-year/contracts'
import type { FYContext, PaginatedResponse } from '../../query/pagination'

// ── Purchase eligibility (the existing-device picker) ───────────────────────

/**
 * An existing inventory device whose acquisition has never been recorded
 * on a supplier bill (manual entries and their carried-forward lineage —
 * in stock OR already sold). Authoritative eligibility lives in the
 * server (/api/inventory/purchase-eligibility — the Go port of the
 * list_purchase_eligible_items RPC, migration 0020); this read is the ONE
 * shared source for the Inventory row action and the New Purchase
 * existing-device picker.
 */
export interface PurchaseEligibleItem {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string | null
  purchase_price: number
  base_selling_price: number
  status: 'in_stock' | 'sold'
}

/** GET /api/inventory/purchase-eligibility — the eligible-device endpoint.
 *  The set is GLOBAL and year-independent (the 0022 canonical device
 *  model): canonical devices from ANY acquisition year, no fy scope. */
export const PURCHASE_ELIGIBILITY_PATH = '/api/inventory/purchase-eligibility'

/** The GET /api/inventory/purchase-eligibility response body. */
export interface PurchaseEligibleItemsResponse {
  items: PurchaseEligibleItem[]
}

// ── Wire types ──────────────────────────────────────────────────────────────

/** One row of the paginated supplier-bill register (the /api/purchases list
 *  shape). */
export interface PurchaseRow {
  id: string
  bill_number: string
  date: string
  financial_year_id: string
  party_id: string
  parties?: { name: string | null; number: string | null } | null
  total: number
  paid: number
  due: number
  bank_account_id: string
  status: 'active' | 'cancelled'
}

/**
 * The application's normalized COMPACT purchase detail — the read-only
 * view (purchases.PurchaseView): the record, the line-item COUNT, the
 * AUTHORITATIVE action capabilities, the record's FY context and the
 * canonical document version. The per-line device rows deliberately
 * never travel (there is NO purchase edit view — the bill PDF carries
 * the recorded lines, exactly the web workspace's presentation); the
 * count is what every client summarizes by.
 */
export interface PurchaseDetail {
  purchase: (PurchaseRow & { parties?: { name: string | null; number: string | null; address: string | null } | null }) | null
  /** The line-item COUNT (an integer — never an array). */
  items: number
  /** The server-computed action capabilities (presentation only). */
  actions: { pay: boolean; payments: boolean }
  /** The record's resolved financial-year context. */
  fy: FYContext
  document: DocumentVersionRef | null
}

// ── Create purchase ─────────────────────────────────────────────────────────

export interface CreatePurchaseItem {
  /**
   * Present ONLY on an existing-device line (Type A): the inventory
   * record this line documents the acquisition of. Identity comes from
   * the record; purchase_price is the confirmed supplier bill cost.
   * Absent on a new-device line (Type B) — the full phone details are
   * entered on the line. The distinction is explicit in the API payload;
   * the server never infers it from an IMEI lookup.
   */
  inventory_item_id?: string
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  purchase_price: string
  base_selling_price: string
}

export interface CreatePurchaseParams {
  partyId: string
  date: string
  items: CreatePurchaseItem[]
  /**
   * Client-side display math only — the server computes the authoritative
   * total/due from the line items (the payload never carries them).
   */
  total: number
  paid: number
  due: number
  bankAccountId: string
  paymentModeId: string
  /**
   * The financial year the purchase posts into. Absent in the new
   * architecture (the backend resolves the single open year itself); callers
   * that still resolve an explicit open year may pass it for legacy parity.
   */
  financialYear?: FinancialYear
}

/** The application-side create result (the snake_case response normalized
 *  to the established camelCase shape). */
export interface CreatePurchaseResult {
  purchaseId: string
  billNumber: string
}

/** The POST /api/purchases response body. */
export interface CreatePurchaseResponse {
  purchase_id: string
  bill_number: string
}

/**
 * One line-item wire payload — the explicit Type A / Type B distinction:
 *  either the linkage to an existing inventory record, or the full
 *  new-device details. The server never infers the kind from an IMEI
 *  lookup.
 */
export type PurchaseItemPayload =
  | { inventory_item_id: string; purchase_price: number }
  | {
      brand: string
      model: string
      imei: string
      ram_rom: string
      color: string
      purchase_price: number
      base_selling_price: number
    }

/** The POST /api/purchases request body. No `financial_year_id` in the new
 *  architecture — the backend resolves the single open year itself. Legacy
 *  callers that pass an explicit open year still send it (the backend
 *  accepts either). */
export interface CreatePurchaseRequestBody {
  party_id: string
  date: string
  paid: number
  bank_account_id: string
  payment_mode_id: string | null
  financial_year_id?: string
  items: PurchaseItemPayload[]
}

/**
 * Build the line-item wire payloads — the ONE canonical Type A / Type B
 * mapping (existing-device linkage vs. trimmed new-device details with
 * numeric coercion), so no application target re-implements it.
 */
export function buildPurchaseItemsPayload(items: CreatePurchaseItem[]): PurchaseItemPayload[] {
  return items.map((item) =>
    item.inventory_item_id
      ? {
          // Type A — existing device linkage.
          inventory_item_id: item.inventory_item_id,
          purchase_price: Number(item.purchase_price),
        }
      : {
          // Type B — genuinely new device (the original payload shape).
          brand: item.brand.trim(),
          model: item.model.trim(),
          imei: item.imei.trim(),
          ram_rom: item.ram_rom.trim(),
          color: item.color.trim(),
          purchase_price: Number(item.purchase_price),
          base_selling_price: Number(item.base_selling_price),
        },
  )
}

// ── Pay purchase (settlement) ────────────────────────────────────────────────

export interface PayPurchaseParams {
  purchaseId: string
  amount: number
  date: string
  bankAccountId: string
  paymentModeId: string | null
}

/** The POST /api/purchases/{id}/payments request body. */
export interface PurchasePaymentRequestBody {
  amount: number
  date: string
  bank_account_id: string
  payment_mode_id: string | null
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (list) / POST (create) — the supplier-bill register base endpoint. */
export const PURCHASES_PATH = '/api/purchases'

/** The page size of the bounded, server-paginated purchases register. */
export const PURCHASES_PAGE_SIZE = 25

/**
 * Build the purchases-register request URL. Parameter order is part of the
 * contract: fy (the explicit historical FY, omitted for normal operation —
 * the backend resolves the open year), search (server-side search text),
 * cursor (the keyset cursor, omitted on the first page), limit (always the
 * canonical page size).
 */
export function purchasesListPath(fy: string | null, search: string, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  if (search) params.set('search', search)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(PURCHASES_PAGE_SIZE))
  return `${PURCHASES_PATH}?${params.toString()}`
}

/** GET — the route-ID-first purchase detail (the bill with its party embed,
 *  the line items with their inventory embeds, and the raw store row). */
export function purchaseDetailPath(purchaseId: string): string {
  return `${PURCHASES_PATH}/${purchaseId}`
}

/** POST — pay a purchase bill (the settlement action). */
export function purchasePaymentsPath(purchaseId: string): string {
  return `${PURCHASES_PATH}/${purchaseId}/payments`
}

// The paginated register envelope and the FY row type are re-exported beside
// the domain they belong to so domain consumers can import the whole
// purchases wire surface from one place.
export type { PaginatedResponse }
export type { FinancialYear }
