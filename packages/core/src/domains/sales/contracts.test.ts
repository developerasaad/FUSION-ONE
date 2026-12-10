// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  PURCHASE_RECOVERY_BILLS_PATH,
  SALES_PAGE_SIZE,
  SALES_PATH,
  buildTradeInPayload,
  saleCancelPath,
  saleDetailFromBody,
  saleDetailPath,
  saleEditViewPath,
  salePaymentsPath,
  salesListPath,
  type CreateSaleRequestBody,
  type CreateSaleResult,
  type ConvertProformaRequestBody,
  type RecoveryBillRequestBody,
  type ResoldTradeIn,
  saleEditViewFromBody,
  type SaleDetail,
  type SaleDetailResponse,
  type SaleEditViewResponse,
  type SalePaymentRequestBody,
  type SaleRow,
  type TradeInPayload,
  type UpdateSaleRequestBody,
} from './contracts'

/** One canonical compact detail body — the LIVE sales.SaleView wire shape
 *  (verified against the Go API 2026-12-10): `{sale, counts, actions, fy,
 *  document}` — the item/trade-in arrays deliberately do NOT travel. */
const detailBody: SaleDetailResponse = {
  sale: {
    id: 'sale-1',
    bill_number: 'SAL-2027-28-0001',
    date: '2027-04-05',
    financial_year_id: 'fy-1',
    party_id: 'party-1',
    total: 55000,
    discount: 0,
    trade_in_credit: 0,
    final_total: 55000,
    paid: 0,
    due: 55000,
    bank_account_id: 'bank-1',
    status: 'active',
  },
  counts: { items: 1, trade_ins: 0, trade_ins_in_stock: 0 },
  actions: { edit: true, cancel: true, delete: true, receive_payment: true, payments: true, reminder: false },
  fy: { id: 'fy-1', start_date: '2027-04-01', end_date: '2028-03-31', status: 'open', readOnly: false },
  document: { version: 'v1' },
}

/** One canonical edit-view body — the LIVE sales.SaleEditView wire shape:
 *  `{sale, items, trade_ins, fy}` (the one view that carries the arrays). */
const editBody: SaleEditViewResponse = {
  sale: detailBody.sale,
  items: [
    {
      id: 'si-1',
      sold_price: 55000,
      inventory_item_id: 'item-1',
      inventory_items: { brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', base_selling_price: 55000 },
    },
  ],
  trade_ins: [],
  fy: detailBody.fy,
}

describe('sales contracts — endpoint identities', () => {
  it('exposes the canonical register/detail endpoint identities', () => {
    expect(SALES_PATH).toBe('/api/sales')
    expect(PURCHASE_RECOVERY_BILLS_PATH).toBe('/api/purchases/recovery-bills')
    expect(saleDetailPath('sale-1')).toBe('/api/sales/sale-1')
    expect(saleEditViewPath('sale-1')).toBe('/api/sales/sale-1/edit')
    expect(salePaymentsPath('sale-1')).toBe('/api/sales/sale-1/payments')
    expect(saleCancelPath('sale-1')).toBe('/api/sales/sale-1/cancel')
  })

  it('keeps the canonical sales register page size', () => {
    expect(SALES_PAGE_SIZE).toBe(25)
  })
})

describe('sales contracts — the register request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced', () => {
    // The exact URLSearchParams sequence of the previous inline code:
    // fy, search, cursor (each only when truthy), then the page limit.
    expect(salesListPath(null, '', '')).toBe('/api/sales?limit=25')
    expect(salesListPath('fy-1', '', '')).toBe('/api/sales?fy=fy-1&limit=25')
    expect(salesListPath(null, 'iphone', '')).toBe('/api/sales?search=iphone&limit=25')
    expect(salesListPath(null, '', 'cursor-9')).toBe('/api/sales?cursor=cursor-9&limit=25')
    expect(salesListPath('fy-2', 'iphone 15', 'cursor-1')).toBe(
      '/api/sales?fy=fy-2&search=iphone+15&cursor=cursor-1&limit=25',
    )
  })

  it('encodes search text exactly like URLSearchParams (application/x-www-form-urlencoded)', () => {
    expect(salesListPath(null, 'a b&c=d', '')).toBe('/api/sales?search=a+b%26c%3Dd&limit=25')
  })
})

describe('sales contracts — the trade-in payload derivation', () => {
  it('builds the wire payload (numeric coercion; empty quoted MRP settles to null)', () => {
    const payload: TradeInPayload[] = buildTradeInPayload([
      {
        id: 'ti-1',
        brand: 'Apple',
        model: 'iPhone 15',
        imei: '123456789012345',
        ram_rom: '8/128',
        color: 'Blue',
        credit_value: '15000',
        mrp: '',
      },
    ])
    expect(payload).toEqual([
      {
        brand: 'Apple',
        model: 'iPhone 15',
        imei: '123456789012345',
        ram_rom: '8/128',
        color: 'Blue',
        credit_value: 15000,
        mrp: null,
      },
    ])
  })

  it('keeps a quoted MRP as a number', () => {
    const [payload] = buildTradeInPayload([
      { id: 'ti-1', brand: 'B', model: 'M', imei: '123456789012345', ram_rom: '8/128', color: 'Black', credit_value: '1', mrp: '79000' },
    ])
    expect(payload.mrp).toBe(79000)
  })
})

describe('sales contracts — the detail derivations (the live wire shapes)', () => {
  it('maps the compact SaleView body 1:1 (counts + actions + fy + document)', () => {
    const detail: SaleDetail = saleDetailFromBody(detailBody)
    expect(detail.sale?.id).toBe('sale-1')
    expect(detail.counts).toEqual({ items: 1, trade_ins: 0, trade_ins_in_stock: 0 })
    expect(detail.actions.receive_payment).toBe(true)
    expect(detail.fy.id).toBe('fy-1')
    expect(detail.document).toEqual({ version: 'v1' })
  })

  it('settles a missing document to null at the boundary', () => {
    const detail = saleDetailFromBody({
      ...detailBody,
      document: undefined as unknown as SaleDetailResponse['document'],
    })
    expect(detail.document).toBeNull()
  })

  it('normalizes the EDIT view (the one contract carrying items + trade_ins → tradeIns)', () => {
    const edit = saleEditViewFromBody(editBody)
    expect(edit.sale?.bill_number).toBe('SAL-2027-28-0001')
    expect(edit.items).toHaveLength(1)
    expect(edit.items[0]?.inventory_items?.brand).toBe('Apple')
    expect(edit.tradeIns).toBe(editBody.trade_ins)
    expect(edit.fy.id).toBe('fy-1')
  })
})

describe('sales contracts — request body types', () => {
  it('accepts the exact create-sale wire body the web mutation built', () => {
    const body: CreateSaleRequestBody = {
      party_id: 'party-1',
      date: '2027-04-05',
      discount: 500,
      paid: 1000,
      bank_account_id: 'bank-1',
      payment_mode_id: null,
      items: [{ inventory_item_id: 'item-1', sold_price: 55000 }],
      trade_ins: buildTradeInPayload([
        { id: 'ti-1', brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', credit_value: '15000', mrp: '' },
      ]),
    }
    expect(body).toEqual({
      party_id: 'party-1',
      date: '2027-04-05',
      discount: 500,
      paid: 1000,
      bank_account_id: 'bank-1',
      payment_mode_id: null,
      items: [{ inventory_item_id: 'item-1', sold_price: 55000 }],
      trade_ins: [{ brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', credit_value: 15000, mrp: null }],
    })
  })

  it('accepts the exact proforma-conversion wire body', () => {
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

  it('accepts the payment and update bodies (payment_mode_id collapses to null)', () => {
    const payment: SalePaymentRequestBody = {
      amount: 500,
      date: '2027-04-06',
      bank_account_id: 'bank-1',
      payment_mode_id: null,
    }
    const update: UpdateSaleRequestBody = {
      date: '2027-04-06',
      discount: 0,
      items: [{ sale_item_id: 'si-1', sold_price: 52000 }],
    }
    expect(payment.payment_mode_id).toBeNull()
    expect(update.items).toHaveLength(1)
  })

  it('accepts the recovery-bill body of the resold trade-in flow', () => {
    const body: RecoveryBillRequestBody = { sale_id: 'sale-1', trade_in_id: 'ti-1' }
    expect(body).toEqual({ sale_id: 'sale-1', trade_in_id: 'ti-1' })
  })
})

describe('sales contracts — result and row types', () => {
  it('accepts the resold trade-in the cancel endpoint reports', () => {
    const resold: ResoldTradeIn = {
      id: 'ti-1',
      sale_id: 'sale-1',
      inventory_item_id: 'item-1',
      brand: 'Apple',
      model: 'iPhone 15',
      imei: '123456789012345',
      ram_rom: '8/128',
      color: 'Blue',
      credit_value: 15000,
      mrp: null,
      purchase_id: null,
      status: 'sold',
    }
    expect(resold.status).toBe('sold')
  })

  it('keeps the register row and create-result shapes the pages consume', () => {
    const row: SaleRow = {
      id: 'sale-1',
      bill_number: 'SAL-2027-28-0001',
      date: '2027-04-05',
      financial_year_id: 'fy-1',
      party_id: 'party-1',
      total: 55000,
      discount: 0,
      trade_in_credit: 0,
      final_total: 55000,
      paid: 55000,
      due: 0,
      bank_account_id: 'bank-1',
      status: 'active',
      proforma_id: null,
    }
    const result: CreateSaleResult = { saleId: 'sale-1', billNumber: 'SAL-2027-28-0001' }
    expect(row.status).toBe('active')
    expect(result.billNumber).toBe('SAL-2027-28-0001')
  })
})
