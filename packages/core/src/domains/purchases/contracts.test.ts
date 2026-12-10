// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  PURCHASES_PAGE_SIZE,
  PURCHASES_PATH,
  PURCHASE_ELIGIBILITY_PATH,
  buildPurchaseItemsPayload,
  purchaseDetailPath,
  purchasePaymentsPath,
  purchasesListPath,
  type CreatePurchaseItem,
  type CreatePurchaseParams,
  type CreatePurchaseRequestBody,
  type CreatePurchaseResult,
  type PayPurchaseParams,
  type PurchaseDetail,
  type PurchaseEligibleItem,
  type PurchaseEligibleItemsResponse,
  type PurchaseItemPayload,
  type PurchasePaymentRequestBody,
  type PurchaseRow,
} from './contracts'

/** The web test suite's canonical create params (purchaseSaveError.test.ts). */
const createParams: CreatePurchaseParams = {
  partyId: 'party-1',
  date: '2027-04-05',
  items: [
    { brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', purchase_price: '50000', base_selling_price: '55000' },
  ],
  total: 50000,
  paid: 1000,
  due: 49000,
  bankAccountId: 'bank-1',
  paymentModeId: 'mode-1',
  financialYear: { id: 'fy-1', start_date: '2027-04-01', end_date: '2028-03-31', status: 'open' },
}

describe('purchases contracts — endpoint identities', () => {
  it('exposes the canonical register/detail/eligibility endpoint identities', () => {
    expect(PURCHASES_PATH).toBe('/api/purchases')
    expect(PURCHASE_ELIGIBILITY_PATH).toBe('/api/inventory/purchase-eligibility')
    expect(purchaseDetailPath('purchase-1')).toBe('/api/purchases/purchase-1')
    expect(purchasePaymentsPath('purchase-1')).toBe('/api/purchases/purchase-1/payments')
  })

  it('keeps the canonical purchases register page size', () => {
    expect(PURCHASES_PAGE_SIZE).toBe(25)
  })
})

describe('purchases contracts — the register request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced', () => {
    expect(purchasesListPath(null, '', '')).toBe('/api/purchases?limit=25')
    expect(purchasesListPath('fy-1', '', '')).toBe('/api/purchases?fy=fy-1&limit=25')
    expect(purchasesListPath(null, 'iphone', '')).toBe('/api/purchases?search=iphone&limit=25')
    expect(purchasesListPath(null, '', 'cursor-9')).toBe('/api/purchases?cursor=cursor-9&limit=25')
    expect(purchasesListPath('fy-1', 'iphone 15', 'cursor-1')).toBe(
      '/api/purchases?fy=fy-1&search=iphone+15&cursor=cursor-1&limit=25',
    )
  })
})

describe('purchases contracts — the line-item payload derivation', () => {
  it('maps an existing-device line to the Type A linkage payload', () => {
    const items: CreatePurchaseItem[] = [
      { inventory_item_id: 'item-1', brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', purchase_price: '50000', base_selling_price: '55000' },
    ]
    const payload: PurchaseItemPayload[] = buildPurchaseItemsPayload(items)
    expect(payload).toEqual([{ inventory_item_id: 'item-1', purchase_price: 50000 }])
  })

  it('maps a new-device line to the trimmed Type B details payload', () => {
    const payload = buildPurchaseItemsPayload([
      { brand: ' Apple ', model: ' iPhone 15 ', imei: '123456789012345', ram_rom: ' 8/128 ', color: ' Blue ', purchase_price: '50000', base_selling_price: '55000' },
    ])
    expect(payload).toEqual([
      { brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', purchase_price: 50000, base_selling_price: 55000 },
    ])
  })
})

describe('purchases contracts — request body types', () => {
  it('accepts the exact create-purchase wire body the web mutation built', () => {
    const body: CreatePurchaseRequestBody = {
      party_id: createParams.partyId,
      date: createParams.date,
      paid: createParams.paid,
      bank_account_id: createParams.bankAccountId,
      payment_mode_id: createParams.paymentModeId || null,
      // No financial_year_id in the new architecture; legacy callers still
      // send it (the backend accepts either).
      ...(createParams.financialYear ? { financial_year_id: createParams.financialYear.id } : {}),
      items: buildPurchaseItemsPayload(createParams.items),
    }
    expect(body).toEqual({
      party_id: 'party-1',
      date: '2027-04-05',
      paid: 1000,
      bank_account_id: 'bank-1',
      payment_mode_id: 'mode-1',
      financial_year_id: 'fy-1',
      items: [{ brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', purchase_price: 50000, base_selling_price: 55000 }],
    })
  })

  it('omits financial_year_id entirely when no explicit year is passed', () => {
    const body: CreatePurchaseRequestBody = {
      party_id: 'party-1',
      date: '2027-04-05',
      paid: 0,
      bank_account_id: 'bank-1',
      payment_mode_id: null,
      items: [],
    }
    expect('financial_year_id' in body).toBe(false)
  })

  it('accepts the pay-purchase params and body (payment_mode_id collapses to null)', () => {
    const params: PayPurchaseParams = {
      purchaseId: 'purchase-1',
      amount: 49000,
      date: '2027-04-06',
      bankAccountId: 'bank-1',
      paymentModeId: null,
    }
    const body: PurchasePaymentRequestBody = {
      amount: params.amount,
      date: params.date,
      bank_account_id: params.bankAccountId,
      payment_mode_id: params.paymentModeId || null,
    }
    expect(body).toEqual({ amount: 49000, date: '2027-04-06', bank_account_id: 'bank-1', payment_mode_id: null })
  })
})

describe('purchases contracts — wire and result types', () => {
  it('accepts the eligible-device response the picker consumes', () => {
    const item: PurchaseEligibleItem = {
      id: 'item-1',
      brand: 'Apple',
      model: 'iPhone 15',
      imei: '123456789012345',
      ram_rom: '8/128',
      color: 'Blue',
      purchase_price: 50000,
      base_selling_price: 55000,
      status: 'in_stock',
    }
    const response: PurchaseEligibleItemsResponse = { items: [item] }
    expect(response.items).toHaveLength(1)
  })

  it('keeps the register row, detail and result shapes the pages consume', () => {
    const row: PurchaseRow = {
      id: 'purchase-1',
      bill_number: 'PUR-2027-28-0001',
      date: '2027-04-05',
      financial_year_id: 'fy-1',
      party_id: 'party-1',
      total: 50000,
      paid: 1000,
      due: 49000,
      bank_account_id: 'bank-1',
      status: 'active',
    }
    // The COMPACT purchase detail (purchases.PurchaseView): the line-item
    // COUNT — never an array (there is no purchase edit view; the bill PDF
    // carries the recorded lines) — plus the authoritative actions, the
    // FY context and the document version.
    const detail: PurchaseDetail = {
      purchase: { ...row, parties: { name: 'Supplier', number: null, address: null } },
      items: 1,
      actions: { pay: true, payments: true },
      fy: {
        id: 'fy-1',
        start_date: '2027-04-01',
        end_date: '2028-03-31',
        status: 'open',
        readOnly: false,
        label: '2027-28',
      },
      document: null,
    }
    const result: CreatePurchaseResult = { purchaseId: 'purchase-1', billNumber: 'PUR-2027-28-0001' }
    expect(row.status).toBe('active')
    expect(detail.items).toBe(1)
    expect(detail.actions.pay).toBe(true)
    expect(result.billNumber).toBe('PUR-2027-28-0001')
  })
})
