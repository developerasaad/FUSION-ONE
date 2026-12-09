// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — inventory domain contracts (shared core).
 *
 * The canonical wire types, request-body types and endpoint identities of
 * the inventory domain: the canonical physical-device registry (migration
 * 0022 — one row per device acquisition, GLOBAL and not FY-scoped), the
 * exact-IMEI lookup the entry form uses as its duplicate pre-check, and
 * the manual add / edit item operations.
 *
 * Moved here from web/src/features/inventory/api.ts (unified application
 * milestone 2). Web re-exports keep existing consumer paths stable during
 * the staged migration; the web module keeps only the TanStack hooks, the
 * apiFetch bindings and the add/edit form validator.
 */

import type { FYContext, PageInfo } from '../../query/pagination'

// ── Wire types ──────────────────────────────────────────────────────────────

/**
 * One row of the canonical physical-device registry (migration 0022): one
 * row per device acquisition. financial_year_id is the ACQUISITION year
 * (provenance), not an operating scope.
 */
export interface InventoryItem {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  purchase_price: number
  base_selling_price: number
  status: 'in_stock' | 'sold'
  /** Absent on search-mapped rows (the search RPC does not return it). */
  source?: 'purchase' | 'trade_in'
  /** The acquisition year (the year the device entered stock). */
  financial_year_id?: string
}

/** One /api/inventory row (the Go API's full device shape). */
export interface InventoryApiRow {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string | null
  purchase_price: number
  base_selling_price: number
  status: 'in_stock' | 'sold'
  source: 'purchase' | 'trade_in'
  financial_year_id: string
  created_at: string
}

/**
 * The inventory list page response. Inventory is GLOBAL (not FY-scoped), so
 * the response carries `filter` (the optional acquisition-year filter
 * context, null when no filter) instead of the standard `fy` echo that
 * FY-scoped lists use.
 */
export interface InventoryPageResponse<TItem> {
  items: TItem[]
  page: PageInfo
  filter: FYContext | null
}

/** The POST /api/inventory and PUT /api/inventory/{id} request body — the
 *  same field set for the manual add and the row edit (the open financial
 *  year is implied by the server on create). */
export interface InventoryItemInput {
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string
  purchase_price: number | null
  base_selling_price: number | null
}

/** The POST /api/inventory and PUT /api/inventory/{id} response body. */
export interface InventoryItemResponse {
  item: InventoryApiRow
}

/** The exact-IMEI lookup response body (every row with that IMEI — ANY
 *  status, ALL years; the caller applies its own in-stock rule). */
export interface InventoryByImeiResponse {
  items: InventoryApiRow[]
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (register) / POST (add item) — the inventory registry base endpoint. */
export const INVENTORY_PATH = '/api/inventory'

/** The page size of the bounded, server-paginated inventory register. */
export const INVENTORY_PAGE_SIZE = 25

/**
 * Build the inventory-register request URL. Parameter order is part of the
 * contract: fy (the ACQUISITION-year filter, omitted for the global current
 * stock — the open year resolved by the backend), status (the optional
 * status filter, omitted for all), search (server-side search text), cursor
 * (the keyset cursor, omitted on the first page), limit (always the
 * canonical page size).
 */
export function inventoryListPath(
  fy: string | null,
  status: string,
  search: string,
  cursor: string,
): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  if (status) params.set('status', status)
  if (search) params.set('search', search)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(INVENTORY_PAGE_SIZE))
  return `${INVENTORY_PATH}?${params.toString()}`
}

/** Build the exact-IMEI lookup request URL (the entry form's duplicate
 *  pre-check): every row with that IMEI — ANY status, ALL years. */
export function inventoryImeiLookupPath(imei: string): string {
  return `${INVENTORY_PATH}?imei=${encodeURIComponent(imei)}`
}

/** PUT (edit row) — one registry row's endpoint. */
export function inventoryItemPath(id: string): string {
  return `${INVENTORY_PATH}/${id}`
}

// ── Pure response derivations ───────────────────────────────────────────────

/**
 * Map an API row to the application's `InventoryItem` shape — the ONE
 * canonical derivation (nullable display columns settle to their empty
 * strings), so no application target re-implements it.
 */
export function toInventoryItem(row: InventoryApiRow): InventoryItem {
  return {
    id: row.id,
    brand: row.brand,
    model: row.model,
    imei: row.imei,
    ram_rom: row.ram_rom ?? '',
    color: row.color ?? '',
    purchase_price: row.purchase_price,
    base_selling_price: row.base_selling_price,
    status: row.status,
    source: row.source,
    financial_year_id: row.financial_year_id,
  }
}
