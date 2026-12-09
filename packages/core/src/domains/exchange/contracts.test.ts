// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  TRADE_INS_PAGE_SIZE,
  TRADE_INS_PATH,
  tradeInsListPath,
  type PaginatedResponse,
  type TradeInRegisterRow,
} from './contracts'

/** The canonical register row — the exchangeNoDocument.test.tsx fixture
 *  (the server's transactional projection + the sale/inventory embeds). */
const registerRow: TradeInRegisterRow = {
  id: 'ti-1',
  sale_id: 'sale-1',
  inventory_item_id: 'inv-1',
  credit_value: 5000,
  mrp: 9000,
  sales: { id: 'sale-1', bill_number: 'SAL-2026-27-0001', financial_year_id: 'fy-1' },
  inventory_items: {
    id: 'inv-1',
    status: 'sold',
    brand: 'Samsung',
    model: 'Galaxy S21',
    imei: '123456789012345',
    ram_rom: '8/128',
    color: 'Gray',
  },
}

describe('exchange contracts — endpoint identities', () => {
  it('exposes the canonical trade-in register endpoint identity and page size', () => {
    expect(TRADE_INS_PATH).toBe('/api/trade-ins')
    expect(TRADE_INS_PAGE_SIZE).toBe(25)
  })
})

describe('exchange contracts — the register request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced (no search parameter)', () => {
    // The exact URLSearchParams sequence of the previous inline code:
    // fy, cursor (each only when truthy), then the page limit.
    // exchangeNoDocument.test.tsx pins the normal-operation request:
    // '/api/trade-ins?limit=25'.
    expect(tradeInsListPath(null, '')).toBe('/api/trade-ins?limit=25')
    expect(tradeInsListPath('fy-1', '')).toBe('/api/trade-ins?fy=fy-1&limit=25')
    expect(tradeInsListPath(null, 'cursor-2')).toBe('/api/trade-ins?cursor=cursor-2&limit=25')
    expect(tradeInsListPath('fy-2', 'cursor-4')).toBe(
      '/api/trade-ins?fy=fy-2&cursor=cursor-4&limit=25',
    )
  })

  it('encodes parameters exactly like URLSearchParams', () => {
    expect(tradeInsListPath('fy a&b', 'cur 1')).toBe(
      '/api/trade-ins?fy=fy+a%26b&cursor=cur+1&limit=25',
    )
  })
})

describe('exchange contracts — the register wire types', () => {
  it('accepts the full register row (transactional facts + both embeds present)', () => {
    expect(registerRow.credit_value).toBe(5000)
    expect(registerRow.mrp).toBe(9000)
    expect(registerRow.sales?.bill_number).toBe('SAL-2026-27-0001')
    expect(registerRow.inventory_items?.status).toBe('sold')
  })

  it('tolerates absent embeds and a null device status (a voided/acquired-away device row)', () => {
    const orphan: TradeInRegisterRow = {
      ...registerRow,
      mrp: null,
      sales: null,
      inventory_items: { id: 'inv-1', status: null, brand: null, model: null, imei: null, ram_rom: null, color: null },
    }
    expect(orphan.sales).toBeNull()
    expect(orphan.mrp).toBeNull()
    expect(orphan.inventory_items?.status).toBeNull()
  })

  it('accepts the FY-scoped paginated register envelope (items + page + fy echo)', () => {
    const page: PaginatedResponse<TradeInRegisterRow> = {
      items: [registerRow],
      page: { next_cursor: null, has_more: false },
      fy: { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open', readOnly: false, label: 'FY 2026–27' },
    }
    expect(page.items[0].id).toBe('ti-1')
    expect(page.fy.label).toBe('FY 2026–27')
    expect(page.page.has_more).toBe(false)
  })
})
