// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  INVENTORY_PAGE_SIZE,
  INVENTORY_PATH,
  inventoryImeiLookupPath,
  inventoryItemPath,
  inventoryListPath,
  toInventoryItem,
  type InventoryApiRow,
  type InventoryByImeiResponse,
  type InventoryItem,
  type InventoryItemInput,
  type InventoryItemResponse,
  type InventoryPageResponse,
} from './contracts'

/** One canonical registry row (the Go API's full device shape). */
const apiRow: InventoryApiRow = {
  id: 'item-1',
  brand: 'Apple',
  model: 'iPhone 15',
  imei: '123456789012345',
  ram_rom: '8/128',
  color: 'Blue',
  purchase_price: 50000,
  base_selling_price: 55000,
  status: 'in_stock',
  source: 'purchase',
  financial_year_id: 'fy-1',
  created_at: '2027-04-05T10:00:00Z',
}

describe('inventory contracts — endpoint identities', () => {
  it('exposes the canonical registry/row endpoint identities', () => {
    expect(INVENTORY_PATH).toBe('/api/inventory')
    expect(inventoryItemPath('item-1')).toBe('/api/inventory/item-1')
  })

  it('keeps the canonical inventory register page size', () => {
    expect(INVENTORY_PAGE_SIZE).toBe(25)
  })
})

describe('inventory contracts — the register request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced', () => {
    // The exact URLSearchParams sequence of the previous inline code:
    // fy, status, search, cursor (each only when truthy), then the page
    // limit — NOTE the status slot between fy and search.
    expect(inventoryListPath(null, '', '', '')).toBe('/api/inventory?limit=25')
    expect(inventoryListPath('fy-1', '', '', '')).toBe('/api/inventory?fy=fy-1&limit=25')
    expect(inventoryListPath(null, 'sold', '', '')).toBe('/api/inventory?status=sold&limit=25')
    expect(inventoryListPath(null, '', 'iphone', '')).toBe('/api/inventory?search=iphone&limit=25')
    expect(inventoryListPath(null, '', '', 'cursor-9')).toBe('/api/inventory?cursor=cursor-9&limit=25')
    expect(inventoryListPath('fy-2', 'in_stock', 'iphone 15', 'cursor-1')).toBe(
      '/api/inventory?fy=fy-2&status=in_stock&search=iphone+15&cursor=cursor-1&limit=25',
    )
  })
})

describe('inventory contracts — the IMEI lookup request URL', () => {
  it('encodes the exact IMEI the inline construction encoded', () => {
    expect(inventoryImeiLookupPath('123456789012345')).toBe('/api/inventory?imei=123456789012345')
    expect(inventoryImeiLookupPath('abc def/ghi')).toBe('/api/inventory?imei=abc%20def%2Fghi')
  })
})

describe('inventory contracts — the row derivation', () => {
  it('maps an API row to the item shape (nullable display columns settle to empty strings)', () => {
    const item: InventoryItem = toInventoryItem(apiRow)
    expect(item).toEqual({
      id: 'item-1',
      brand: 'Apple',
      model: 'iPhone 15',
      imei: '123456789012345',
      ram_rom: '8/128',
      color: 'Blue',
      purchase_price: 50000,
      base_selling_price: 55000,
      status: 'in_stock',
      source: 'purchase',
      financial_year_id: 'fy-1',
    })
  })

  it('settles null display columns to empty strings at the boundary', () => {
    const item = toInventoryItem({ ...apiRow, ram_rom: null, color: null })
    expect(item.ram_rom).toBe('')
    expect(item.color).toBe('')
  })
})

describe('inventory contracts — request and response body types', () => {
  it('accepts the add/edit item body (the same field set for both operations)', () => {
    const input: InventoryItemInput = {
      brand: 'Apple',
      model: 'iPhone 15',
      imei: '123456789012345',
      ram_rom: '8/128',
      color: 'Blue',
      purchase_price: 50000,
      base_selling_price: 55000,
    }
    const response: InventoryItemResponse = { item: apiRow }
    expect(input.purchase_price).toBe(50000)
    expect(response.item.id).toBe('item-1')
  })

  it('accepts the page and IMEI-lookup envelopes (filter replaces the fy echo)', () => {
    const page: InventoryPageResponse<InventoryApiRow> = {
      items: [apiRow],
      page: { next_cursor: 'cursor-2', has_more: true },
      filter: null,
    }
    const byImei: InventoryByImeiResponse = { items: [apiRow] }
    expect(page.filter).toBeNull()
    expect(page.page.has_more).toBe(true)
    expect(byImei.items).toHaveLength(1)
  })

  it('accepts the acquisition-year filter context in the page envelope', () => {
    const page: InventoryPageResponse<InventoryItem> = {
      items: [],
      page: { next_cursor: null, has_more: false },
      filter: { id: 'fy-1', start_date: '2027-04-01', end_date: '2028-03-31', status: 'closed', readOnly: true },
    }
    expect(page.filter?.id).toBe('fy-1')
  })
})
