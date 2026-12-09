// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — exchange domain contracts (shared core).
 *
 * The canonical wire types, endpoint identity and path builder of the
 * exchange register — the virtual-acquisition view over received trade-in
 * devices (GET /api/trade-ins): one bounded, server-paginated row per
 * trade-in transaction with the TRANSACTIONAL facts (credit value, quoted
 * MRP) plus the originating-sale and inventory embeds. Inventory is the
 * single source of truth for the device's physical identity — trade_ins
 * holds only the transactional facts, so the register's device columns are
 * read through the inventory embed and carry no document concept at all.
 * The register takes no search parameter.
 *
 * The wire surface moved here from the inline declarations in
 * web/src/pages/exchange/ExchangePage.tsx (unified application milestone 2,
 * batch 4c); the page keeps only the TanStack query binding and its
 * presentation. The received-device (actual trade-in) submission shape is
 * owned by the sales domain (CreateTradeIn/TradeInPayload) and the
 * recovery-bill surface by the purchases flow — never re-declared here.
 */

import type { PaginatedResponse } from '../../query/pagination'

// ── Wire types ──────────────────────────────────────────────────────────────

/** The originating sale embed (one trade-in's sale). */
export interface TradeInSaleEmbed {
  id: string
  bill_number: string
  financial_year_id: string
}

/**
 * The device's identity + current status (Inventory is the single source of
 * truth for physical identity — trade_ins holds only the transactional
 * facts). `status` is the canonical in_stock/sold lifecycle vocabulary
 * served as a plain string, null when the device row is absent.
 */
export interface TradeInItemEmbed {
  id: string
  status: string | null
  brand: string | null
  model: string | null
  imei: string | null
  ram_rom: string | null
  color: string | null
}

/**
 * One trade-in register row — the backend's TradeInRegisterRow wire shape
 * (the exchange page's projection: transactional facts + the sale/inventory
 * embeds, no document or party-document concept).
 */
export interface TradeInRegisterRow {
  id: string
  sale_id: string
  inventory_item_id: string
  credit_value: number
  mrp: number | null
  sales: TradeInSaleEmbed | null
  inventory_items: TradeInItemEmbed | null
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET — the exchange register base endpoint (the trade-in register). */
export const TRADE_INS_PATH = '/api/trade-ins'

/** The page size of the bounded, server-paginated trade-in register. */
export const TRADE_INS_PAGE_SIZE = 25

/**
 * Build the exchange-register request URL. Parameter order is part of the
 * contract: fy (the explicit historical FY, omitted for normal operation —
 * the backend resolves the open year; the resolved year rides the
 * response's `fy` echo), cursor (the keyset cursor, omitted on the first
 * page), limit (always the canonical page size). NO search parameter — the
 * register is not searchable.
 */
export function tradeInsListPath(fy: string | null, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(TRADE_INS_PAGE_SIZE))
  return `${TRADE_INS_PATH}?${params.toString()}`
}

// The paginated register envelope is re-exported beside the domain it
// belongs to so domain consumers can import the whole exchange wire surface
// from one place.
export type { PaginatedResponse }
