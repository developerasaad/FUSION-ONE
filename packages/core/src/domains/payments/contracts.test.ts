// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  PAYMENTS_PAGE_SIZE,
  PAYMENTS_PATH,
  invoicePaymentsPath,
  paymentContextPath,
  paymentsRegisterPath,
  type InvoicePaymentRow,
  type InvoicePaymentsResponse,
  type PaymentContext,
  type PaymentContextAccount,
  type PaymentContextMode,
  type PaymentContextOpenYear,
  type PaymentMode,
  type PaymentRow,
  type PurchasePaymentRequestBody,
  type SalePaymentRequestBody,
} from './contracts'
import type { BankAccountRow } from '../accounts/contracts'

/** The canonical payment-context fixture (the paymentDialog.test.tsx
 *  allowedContext shape — the dialog's business constraints come from the
 *  SERVER context, never reconstructed client-side). */
const context: PaymentContext = {
  allowed: true,
  bill_number: 'SAL-2027-28-0001',
  date: '2027-04-05',
  total: 10000,
  paid: 6000,
  due: 4000,
  status: 'active',
  open_year: { id: 'fy-2027-28', start_date: '2027-04-01', end_date: '2028-03-31' },
  maximum_amount: 4000,
  minimum_date: '2027-04-05',
  maximum_date: '2027-10-12',
  business_date: '2027-10-12',
  accounts: [
    { id: 'bank-hdfc', name: 'HDFC Current', is_cash: false },
    { id: 'bank-cash', name: 'Cash', is_cash: true },
  ],
  payment_modes: [
    { id: 'mode-1', bank_account_id: 'bank-hdfc', name: 'UPI' },
    { id: 'mode-2', bank_account_id: 'bank-hdfc', name: 'IMPS' },
  ],
}

describe('payments contracts — endpoint identities', () => {
  it('exposes the canonical register endpoint identity', () => {
    expect(PAYMENTS_PATH).toBe('/api/payments')
  })

  it('builds the invoice payment-history paths from the owning domains canonical paths', () => {
    expect(invoicePaymentsPath('sale', 'sale-1')).toBe('/api/sales/sale-1/payments')
    expect(invoicePaymentsPath('purchase', 'purchase-1')).toBe('/api/purchases/purchase-1/payments')
  })

  it('builds the payment-context paths on both invoice kinds', () => {
    expect(paymentContextPath('sale', 'sale-1')).toBe('/api/sales/sale-1/payment-context')
    expect(paymentContextPath('purchase', 'purchase-1')).toBe('/api/purchases/purchase-1/payment-context')
  })

  it('keeps the canonical payments register page size', () => {
    expect(PAYMENTS_PAGE_SIZE).toBe(25)
  })
})

describe('payments contracts — the register request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced', () => {
    // The exact URLSearchParams sequence of the previous inline code:
    // direction (always), fy, search, cursor (each only when truthy), then
    // the page limit.
    expect(paymentsRegisterPath('in', null, '', '')).toBe('/api/payments?direction=in&limit=25')
    expect(paymentsRegisterPath('out', 'fy-1', '', '')).toBe(
      '/api/payments?direction=out&fy=fy-1&limit=25',
    )
    expect(paymentsRegisterPath('in', null, 'priya', '')).toBe(
      '/api/payments?direction=in&search=priya&limit=25',
    )
    expect(paymentsRegisterPath('in', null, '', 'cursor-9')).toBe(
      '/api/payments?direction=in&cursor=cursor-9&limit=25',
    )
    expect(paymentsRegisterPath('out', 'fy-2', 'priya verma', 'cursor-1')).toBe(
      '/api/payments?direction=out&fy=fy-2&search=priya+verma&cursor=cursor-1&limit=25',
    )
  })

  it('encodes search text exactly like URLSearchParams (application/x-www-form-urlencoded)', () => {
    expect(paymentsRegisterPath('in', null, 'a b&c=d', '')).toBe(
      '/api/payments?direction=in&search=a+b%26c%3Dd&limit=25',
    )
  })
})

describe('payments contracts — the record-payment context wire shape', () => {
  it('accepts the authoritative context the dialog renders (constraints from the server)', () => {
    expect(context.allowed).toBe(true)
    expect(context.maximum_amount).toBe(4000)
    expect(context.minimum_date).toBe('2027-04-05')
    expect(context.accounts).toHaveLength(2)
    expect(context.payment_modes[0]).toEqual({ id: 'mode-1', bank_account_id: 'bank-hdfc', name: 'UPI' })
  })

  it('accepts the not-allowed shape (a reason always accompanies allowed=false; null window)', () => {
    const denied: PaymentContext = {
      ...context,
      allowed: false,
      reason: 'no_open_year',
      open_year: null,
      minimum_date: null,
      maximum_date: null,
    }
    expect(denied.reason).toBe('no_open_year')
    expect(denied.open_year).toBeNull()
  })

  it('aliases the context pickers to the accounts domain canonical rows (not second declarations)', () => {
    const account: PaymentContextAccount = { id: 'bank-1', name: 'HDFC Current', is_cash: false }
    const mode: PaymentContextMode = { id: 'mode-1', bank_account_id: 'bank-1', name: 'UPI' }
    // The same wire rows — assignable both ways without any cast.
    const pickerAccount: BankAccountRow = account
    const openYear: PaymentContextOpenYear = { id: 'fy-1', start_date: '2027-04-01', end_date: '2028-03-31' }
    expect(pickerAccount.is_cash).toBe(false)
    expect(mode.bank_account_id).toBe('bank-1')
    expect(openYear.start_date).toBe('2027-04-01')
  })
})

describe('payments contracts — the register and history wire shapes', () => {
  it('accepts the register row both directions serve (the unused embed simply absent)', () => {
    const received: PaymentRow = {
      id: 'pay-in-1',
      date: '2026-10-01',
      amount: 2500,
      sale_id: 'sale-1',
      parties: { id: 'party-1', name: 'Priya Verma' },
      bank_accounts: { name: 'HDFC' },
      payment_modes: { name: 'UPI' },
      sales: { bill_number: 'SAL-2026-27-0001' },
    }
    const made: PaymentRow = {
      id: 'pay-out-1',
      date: '2026-10-02',
      amount: 1200,
      purchase_id: 'purchase-1',
      purchases: { bill_number: 'PUR-2026-27-0001' },
    }
    expect(received.sales?.bill_number).toBe('SAL-2026-27-0001')
    expect(made.sale_id).toBeUndefined()
  })

  it('accepts the invoice payment-history body (amount as number or serialized string)', () => {
    const payments: InvoicePaymentRow[] = [
      { id: 'pay-1', amount: '4000.00', date: '2026-10-01', payment_modes: { name: 'UPI' }, bank_accounts: { name: 'HDFC Current' } },
      { id: 'pay-2', amount: 2000, date: '2026-10-05', payment_modes: null, bank_accounts: null },
    ]
    const body: InvoicePaymentsResponse = { payments }
    expect(body.payments).toHaveLength(2)
  })

  it('keeps the minimal display projection PaymentMode (the common type moved from features/types)', () => {
    const mode: PaymentMode = { id: 'mode-1', name: 'UPI' }
    expect(mode).toEqual({ id: 'mode-1', name: 'UPI' })
  })
})

describe('payments contracts — the payment submission bodies (owned by sales/purchases)', () => {
  it('re-exports the ONE canonical submission wire shape under each owning domain name', () => {
    const saleBody: SalePaymentRequestBody = {
      amount: 4000,
      date: '2027-04-06',
      bank_account_id: 'bank-1',
      payment_mode_id: null,
    }
    const purchaseBody: PurchasePaymentRequestBody = {
      amount: 1200,
      date: '2027-04-06',
      bank_account_id: 'bank-1',
      payment_mode_id: 'mode-1',
    }
    // The identical wire shape (the receive_payment / pay_purchase bodies).
    expect(Object.keys(saleBody)).toEqual(['amount', 'date', 'bank_account_id', 'payment_mode_id'])
    expect(Object.keys(purchaseBody)).toEqual(['amount', 'date', 'bank_account_id', 'payment_mode_id'])
  })
})
