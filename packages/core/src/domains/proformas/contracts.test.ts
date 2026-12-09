// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  PROFORMAS_PAGE_SIZE,
  PROFORMAS_PATH,
  proformaDetailFromBody,
  proformaDetailPath,
  proformaEditViewPath,
  proformaVoidPath,
  proformasListPath,
  type ConvertProformaRequestBody,
  type CreateProformaRequestBody,
  type CreateProformaResult,
  type ProformaDetail,
  type ProformaDetailResponse,
  type ProformaEditView,
  type ProformaRow,
  type ProformaStatus,
  type UpdateProformaRequestBody,
} from './contracts'

/** One canonical detail body — the server names the proposed trade-in array
 *  `trade_ins` and stamps the lifecycle link `converted_sale`. */
const detailBody: ProformaDetailResponse = {
  proforma: {
    id: 'pro-1',
    bill_number: 'PRO-2027-28-0001',
    date: '2027-04-05',
    financial_year_id: 'fy-1',
    party_id: 'party-1',
    parties: { id: 'party-1', name: 'Aditya Singh', number: '919876543210', address: null },
    total: 55000,
    discount: 0,
    trade_in_credit: 0,
    final_total: 55000,
    status: 'active',
  },
  items: [
    {
      id: 'pi-1',
      description: null,
      qty: 1,
      rate: 55000,
      discount: 0,
      value: 55000,
      inventory_item_id: 'item-1',
      inventory_items: {
        id: 'item-1',
        brand: 'Apple',
        model: 'iPhone 15',
        imei: '123456789012345',
        ram_rom: '8/128',
        color: 'Blue',
        base_selling_price: 55000,
        status: 'in_stock',
      },
    },
  ],
  trade_ins: [
    { id: 'ti-1', description: 'Old phone, working', qty: 1, rate: 5000, value: 5000 },
  ],
  converted_sale: null,
  store: null,
  document: { version: 'v1' },
}

describe('proformas contracts — endpoint identities', () => {
  it('exposes the canonical register/detail/edit/void endpoint identities', () => {
    expect(PROFORMAS_PATH).toBe('/api/proformas')
    expect(proformaDetailPath('pro-1')).toBe('/api/proformas/pro-1')
    expect(proformaEditViewPath('pro-1')).toBe('/api/proformas/pro-1/edit')
    expect(proformaVoidPath('pro-1')).toBe('/api/proformas/pro-1/void')
  })

  it('keeps the canonical quotation register page size', () => {
    expect(PROFORMAS_PAGE_SIZE).toBe(25)
  })
})

describe('proformas contracts — the register request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced', () => {
    // The exact URLSearchParams sequence of the previous inline code:
    // fy, search, cursor (each only when truthy), then the page limit.
    expect(proformasListPath(null, '', '')).toBe('/api/proformas?limit=25')
    expect(proformasListPath('fy-1', '', '')).toBe('/api/proformas?fy=fy-1&limit=25')
    expect(proformasListPath(null, 'iphone', '')).toBe('/api/proformas?search=iphone&limit=25')
    expect(proformasListPath(null, '', 'cursor-9')).toBe('/api/proformas?cursor=cursor-9&limit=25')
    expect(proformasListPath('fy-2', 'iphone 15', 'cursor-1')).toBe(
      '/api/proformas?fy=fy-2&search=iphone+15&cursor=cursor-1&limit=25',
    )
  })

  it('encodes search text exactly like URLSearchParams (application/x-www-form-urlencoded)', () => {
    expect(proformasListPath(null, 'a b&c=d', '')).toBe('/api/proformas?search=a+b%26c%3Dd&limit=25')
  })
})

describe('proformas contracts — the detail derivation', () => {
  it('normalizes the server trade_ins array to the established tradeIns shape', () => {
    const detail: ProformaDetail = proformaDetailFromBody(detailBody)
    expect(detail.proforma?.id).toBe('pro-1')
    expect(detail.items).toBe(detailBody.items)
    expect(detail.tradeIns).toBe(detailBody.trade_ins)
    expect(detail.document).toEqual({ version: 'v1' })
  })

  it('settles a missing converted_sale and a missing document to null at the boundary', () => {
    const detail = proformaDetailFromBody({
      ...detailBody,
      converted_sale: undefined as unknown as ProformaDetailResponse['converted_sale'],
      document: undefined as unknown as ProformaDetailResponse['document'],
    })
    expect(detail.convertedSale).toBeNull()
    expect(detail.document).toBeNull()
  })

  it('keeps the converted lifecycle link through the normalization', () => {
    const detail = proformaDetailFromBody({
      ...detailBody,
      converted_sale: { id: 'sale-9', bill_number: 'SAL-2027-28-0004', status: 'active' },
    })
    expect(detail.convertedSale).toEqual({ id: 'sale-9', bill_number: 'SAL-2027-28-0004', status: 'active' })
  })

  it('accepts the edit-view body (the same wire shape under its own endpoint)', () => {
    const editBody: ProformaEditView = detailBody
    const detail = proformaDetailFromBody(editBody)
    expect(detail.proforma?.bill_number).toBe('PRO-2027-28-0001')
    expect(detail.store).toBeNull()
  })
})

describe('proformas contracts — request body types', () => {
  it('accepts the exact create-quotation wire body the web mutation built (no explicit FY)', () => {
    const body: CreateProformaRequestBody = {
      party_id: 'party-1',
      date: '2027-04-05',
      discount: 500,
      items: [{ inventory_item_id: 'item-1', rate: 55000 }],
      trade_ins: [{ description: 'Old phone, working', qty: 1, rate: 5000 }],
    }
    expect(body).toEqual({
      party_id: 'party-1',
      date: '2027-04-05',
      discount: 500,
      items: [{ inventory_item_id: 'item-1', rate: 55000 }],
      trade_ins: [{ description: 'Old phone, working', qty: 1, rate: 5000 }],
    })
    expect('financial_year_id' in body).toBe(false)
  })

  it('tolerates the legacy-parity financial_year_id carrier (the backend accepts either)', () => {
    const body: CreateProformaRequestBody = {
      party_id: 'party-1',
      date: '2027-04-05',
      discount: 0,
      financial_year_id: 'fy-1',
      items: [],
      trade_ins: [],
    }
    expect(body.financial_year_id).toBe('fy-1')
  })

  it('accepts the exact update-quotation wire body (a revision — no financial_year_id)', () => {
    const body: UpdateProformaRequestBody = {
      party_id: 'party-2',
      date: '2027-04-06',
      discount: 100,
      items: [{ inventory_item_id: 'item-2', rate: 12000 }],
      trade_ins: [{ description: 'Charger swap', qty: null, rate: 300 }],
    }
    expect(body.party_id).toBe('party-2')
    expect(body.trade_ins[0].qty).toBeNull()
    expect('financial_year_id' in body).toBe(false)
  })

  it('re-exports the sales-owned conversion wire body as the domain vocabulary', () => {
    const body: ConvertProformaRequestBody = {
      proforma_id: 'pro-1',
      date: '2027-04-05',
      items: [{ proforma_item_id: 'pi-1', inventory_item_id: null }],
      trade_ins: [],
      paid: 0,
      bank_account_id: 'bank-1',
      payment_mode_id: null,
    }
    expect(body.proforma_id).toBe('pro-1')
    expect(body.items[0]).toEqual({ proforma_item_id: 'pi-1', inventory_item_id: null })
  })
})

describe('proformas contracts — row, result and status types', () => {
  it('keeps the register row and create-result shapes the pages consume', () => {
    const row: ProformaRow = {
      id: 'pro-1',
      bill_number: 'PRO-2027-28-0001',
      date: '2027-04-05',
      financial_year_id: 'fy-1',
      party_id: 'party-1',
      total: 55000,
      discount: 0,
      trade_in_credit: 0,
      final_total: 55000,
      status: 'active',
    }
    const result: CreateProformaResult = { proformaId: 'pro-1', billNumber: 'PRO-2027-28-0001' }
    expect(row.status).toBe('active')
    expect(result.billNumber).toBe('PRO-2027-28-0001')
  })

  it('keeps the conversion-restriction status vocabulary exactly as the backend defines it', () => {
    const statuses: ProformaStatus[] = ['active', 'converted', 'void']
    expect(statuses).toHaveLength(3)
  })
})
