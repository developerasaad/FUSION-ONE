// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  PROFORMAS_PAGE_SIZE,
  PROFORMAS_PATH,
  proformaDetailFromBody,
  proformaDetailPath,
  proformaEditViewFromBody,
  proformaEditViewPath,
  proformaVoidPath,
  proformasListPath,
  type ConvertProformaRequestBody,
  type CreateProformaRequestBody,
  type CreateProformaResult,
  type ProformaDetail,
  type ProformaDetailResponse,
  type ProformaEditViewResponse,
  type ProformaRow,
  type ProformaStatus,
  type UpdateProformaRequestBody,
} from './contracts'

/** The record row shared by both views (the wire shape the Go service's
 *  jsonb_build_object emits — bill_number, party embed, the authoritative
 *  totals, the status vocabulary). */
const proformaRow = {
  id: 'pro-1',
  bill_number: 'PRO-2027-28-0001',
  date: '2027-04-05',
  financial_year_id: 'fy-1',
  party_id: 'party-1',
  parties: { id: 'party-1', name: 'Aditya Singh', number: '+919876543210', address: null },
  total: 67000,
  discount: 2000,
  trade_in_credit: 5000,
  final_total: 60000,
  status: 'active' as const,
}

/** The resolved-FY echo (financialyear.FYContext wire shape). */
const fyEcho = {
  id: 'fy-1',
  start_date: '2027-04-01',
  end_date: '2028-03-31',
  status: 'open',
  readOnly: false,
  explicit: false,
  label: 'FY 2027-28',
}

/**
 * One canonical COMPACT detail body — the REAL Go sales.ProformaView wire
 * shape (verified against the live API 2026-12-10): `{proforma, counts,
 * actions, converted_sale, fy, document}` and NOTHING else. The per-line
 * rows deliberately never travel on this view (the regression this
 * fixture enforces: there is NO items array and NO trade_ins array here —
 * the editable representation carries them).
 */
const compactDetailBody: ProformaDetailResponse = {
  proforma: proformaRow,
  counts: { items: 2, trade_ins: 1 },
  actions: { convert: true, edit: true, void: true },
  converted_sale: null,
  fy: fyEcho,
  document: { version: 'v1' },
}

/**
 * One canonical EDIT-VIEW body — the REAL Go sales.ProformaEditView wire
 * shape (verified against the live API 2026-12-10): `{proforma, items,
 * trade_ins, fy}` — the one view that carries the full quoted lines and
 * proposed trade-ins.
 */
const editViewBody: ProformaEditViewResponse = {
  proforma: proformaRow,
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
    {
      id: 'pi-2',
      description: 'Screen guard',
      qty: 1,
      rate: 1200,
      discount: 0,
      value: 1200,
      inventory_item_id: null,
      inventory_items: null,
    },
  ],
  trade_ins: [{ id: 'ti-1', description: 'Old phone, working', qty: 1, rate: 5000, value: 5000 }],
  fy: fyEcho,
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

describe('proformas contracts — the compact detail derivation', () => {
  it('normalizes the REAL compact view: counts + actions + fy pass through, converted_sale → convertedSale', () => {
    const detail: ProformaDetail = proformaDetailFromBody(compactDetailBody)
    expect(detail.proforma?.id).toBe('pro-1')
    expect(detail.counts).toEqual({ items: 2, trade_ins: 1 })
    expect(detail.actions).toEqual({ convert: true, edit: true, void: true })
    expect(detail.fy).toEqual(fyEcho)
    expect(detail.document).toEqual({ version: 'v1' })
    expect(detail.convertedSale).toBeNull()
  })

  it('carries NO per-line arrays on the compact view — the detail shape cannot express a quoted line (the data-loss guard)', () => {
    const detail = proformaDetailFromBody(compactDetailBody)
    // The compact view never fabricates an items/trade-ins array: the
    // normalized shape carries the COUNTS only. A consumer that tried to
    // seed an editor draft from this view could not even read `items` —
    // the property does not exist on the contract.
    expect('items' in detail).toBe(false)
    expect('tradeIns' in detail).toBe(false)
    expect('store' in detail).toBe(false)
    expect(detail.counts.items).toBe(2)
    expect(detail.counts.trade_ins).toBe(1)
  })

  it('settles a missing converted_sale and a missing document to null at the boundary', () => {
    const detail = proformaDetailFromBody({
      ...compactDetailBody,
      converted_sale: undefined as unknown as ProformaDetailResponse['converted_sale'],
      document: undefined as unknown as ProformaDetailResponse['document'],
    })
    expect(detail.convertedSale).toBeNull()
    expect(detail.document).toBeNull()
  })

  it('keeps the converted lifecycle link through the normalization', () => {
    const detail = proformaDetailFromBody({
      ...compactDetailBody,
      converted_sale: { id: 'sale-9', bill_number: 'SAL-2027-28-0004', status: 'active' },
    })
    expect(detail.convertedSale).toEqual({ id: 'sale-9', bill_number: 'SAL-2027-28-0004', status: 'active' })
  })
})

describe('proformas contracts — the editable representation derivation', () => {
  it('preserves EVERY quoted line and proposed trade-in through the normalization (the data-loss regression)', () => {
    const editable = proformaEditViewFromBody(editViewBody)
    expect(editable.proforma.id).toBe('pro-1')
    expect(editable.items).toHaveLength(2)
    expect(editable.items[0].inventory_items?.model).toBe('iPhone 15')
    expect(editable.items[0].rate).toBe(55000)
    // The legacy free-text line survives unmapped — the editor surfaces it
    // for explicit device mapping instead of silently dropping it.
    expect(editable.items[1]).toMatchObject({ id: 'pi-2', description: 'Screen guard', inventory_item_id: null })
    expect(editable.tradeIns).toEqual([{ id: 'ti-1', description: 'Old phone, working', qty: 1, rate: 5000, value: 5000 }])
    expect(editable.fy).toEqual(fyEcho)
  })

  it('carries no counts/actions/document on the editable shape — the editor consumes lines, not capabilities', () => {
    const editable = proformaEditViewFromBody(editViewBody)
    expect('counts' in editable).toBe(false)
    expect('actions' in editable).toBe(false)
    expect('document' in editable).toBe(false)
  })

  it('rejects a compact detail body at the TYPE level — the wire split is enforced by construction', () => {
    // A compact detail body has no `items`/`trade_ins` arrays, so it
    // cannot even be passed to the editable normalizer. The @ts-expect-
    // error lines below are the compile-time proof this batch exists for:
    // the two views are DISTINCT contracts, and only the editable one can
    // seed an editor draft.
    // @ts-expect-error — ProformaDetailResponse lacks items/trade_ins (the compact view)
    proformaEditViewFromBody(compactDetailBody)
    // @ts-expect-error — ProformaEditViewResponse lacks counts/actions (the editable view)
    proformaDetailFromBody(editViewBody)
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
