// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — payments domain contracts (shared core).
 *
 * The canonical wire types, endpoint identities and path builders of the
 * payments domain: the server-paginated money register (GET /api/payments —
 * one direction per request, `direction=in` serving received sales
 * payments and `direction=out` serving made purchase payments), one
 * invoice/bill's payment history (GET /api/{sales|purchases}/{id}/payments
 * — the same endpoints that accept the POST record-payment submissions),
 * and the authoritative record-payment context (GET
 * /api/{sales|purchases}/{id}/payment-context — eligibility + reason, the
 * amount bound, the admissible date window and the banking pickers; the
 * client renders the constraints and NEVER reconstructs the policy; the
 * receive_payment / pay_purchase RPCs remain the authoritative revalidation
 * at submit time).
 *
 * The payment ACTION's submission bodies are owned by the domains that own
 * the endpoints (extracted with sales/purchases in batch 4a):
 * `SalePaymentRequestBody` (POST /api/sales/{id}/payments) and
 * `PurchasePaymentRequestBody` (POST /api/purchases/{id}/payments) — the
 * identical wire shape `{ amount, date, bank_account_id, payment_mode_id }`.
 * They are re-exported below as the payments domain's submission vocabulary
 * — never re-declared here.
 *
 * The `PaymentMode` type moved here from web/src/features/types/common.ts;
 * every other symbol moved here from web/src/features/payments/api.ts
 * (unified application milestone 2, batch 4b). Web re-exports keep existing
 * consumer paths stable during the staged migration; the web module keeps
 * only the TanStack hooks and the apiFetch bindings.
 */

import type { BankAccountRow, PaymentModeRow } from '../accounts/contracts'
import { SALES_PATH, salePaymentsPath } from '../sales/contracts'
import { PURCHASES_PATH, purchasePaymentsPath } from '../purchases/contracts'
import type { PaginatedResponse } from '../../query/pagination'

// ── Wire types ──────────────────────────────────────────────────────────────

/**
 * The application's payment-mode shape (moved from
 * web/src/features/types/common.ts) — the minimal display projection
 * (id + name). The fuller picker row is the accounts domain's
 * `PaymentModeRow`; the two are distinct established contracts.
 */
export interface PaymentMode {
  id: string
  name: string
}

/** One payment row as the Payments dialog presents it (the invoice/bill
 *  payment-history read). `amount` arrives as a number or a serialized
 *  numeric string depending on the JSON path — both are tolerated. */
export interface InvoicePaymentRow {
  id: string
  amount: string | number
  date: string
  payment_modes?: { name: string } | null
  bank_accounts?: { name: string } | null
}

/** The GET /api/{sales|purchases}/{id}/payments response body — ALL
 *  payments recorded against one invoice/bill, oldest first (including
 *  the initial payment made during invoice/bill creation). */
export interface InvoicePaymentsResponse {
  payments: InvoicePaymentRow[]
}

/**
 * One row of the payments register (covers BOTH directions — the server
 * returns `sales` for `direction=in` and `purchases` for `direction=out`;
 * the unused embed is simply absent).
 */
export interface PaymentRow {
  id: string
  amount: number
  date: string
  /** The paid bill's own FK (only one of `sale_id` / `purchase_id` is set
   *  per direction; both are tolerated for type-safety). */
  sale_id?: string
  purchase_id?: string
  parties?: { id: string; name: string | null } | null
  bank_accounts?: { name: string | null } | null
  payment_modes?: { name: string | null } | null
  sales?: { bill_number: string } | null
  purchases?: { bill_number: string } | null
}

// ── The record-payment context (the server-owned business contract) ─────────

/** The single open financial year's scope, as the payment context carries it. */
export interface PaymentContextOpenYear {
  id: string
  start_date: string
  end_date: string
}

/**
 * The context's bank-account picker row — the SAME wire row as the accounts
 * domain's `BankAccountRow` (the Go API's one BankAccount type serves both
 * /api/bank-accounts and the context embed), under the payment-context's
 * established name: an alias, not a second declaration.
 */
export type PaymentContextAccount = BankAccountRow

/**
 * The context's payment-mode picker row — the SAME wire row as the accounts
 * domain's `PaymentModeRow` (the Go API's one PaymentMode type serves both
 * /api/payment-modes and the context embed), under the payment-context's
 * established name: an alias, not a second declaration.
 */
export type PaymentContextMode = PaymentModeRow

/**
 * The authoritative record-payment contract (GET
 * /api/{sales|purchases}/{id}/payment-context). The reasons are stable
 * contract values: cancelled | paid_in_full | no_open_year |
 * empty_date_window. The zero values are never authoritative: `allowed:
 * false` always carries a `reason`; `minimum_date`/`maximum_date` are null
 * when no window exists (no open year).
 */
export interface PaymentContext {
  allowed: boolean
  reason?: string
  bill_number: string
  date: string
  total: number
  paid: number
  due: number
  status: string
  open_year: PaymentContextOpenYear | null
  maximum_amount: number
  minimum_date: string | null
  maximum_date: string | null
  business_date: string
  accounts: PaymentContextAccount[]
  payment_modes: PaymentContextMode[]
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (register) — the money register base endpoint (one direction per
 *  request via the `direction` query parameter). */
export const PAYMENTS_PATH = '/api/payments'

/** The page size of the bounded, server-paginated payments register. */
export const PAYMENTS_PAGE_SIZE = 25

/**
 * Build the payments-register request URL. Parameter order is part of the
 * contract: direction (always present — `in` received sales payments,
 * `out` made purchase payments), fy (the explicit historical FY, omitted
 * for normal operation — the backend resolves the open year), search (the
 * server-side search text matching the party name or the referenced bill
 * number, omitted when empty), cursor (the keyset cursor, omitted on the
 * first page), limit (always the canonical page size).
 */
export function paymentsRegisterPath(
  direction: 'in' | 'out',
  fy: string | null,
  search: string,
  cursor: string,
): string {
  const params = new URLSearchParams()
  params.set('direction', direction)
  if (fy) params.set('fy', fy)
  if (search) params.set('search', search)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(PAYMENTS_PAGE_SIZE))
  return `${PAYMENTS_PATH}?${params.toString()}`
}

/**
 * Build one invoice/bill's payment-history request URL (the GET read of
 * the payment-history endpoint). The identity is the canonical submission
 * path owned by the invoice's domain — `salePaymentsPath` for a sale,
 * `purchasePaymentsPath` for a purchase — composed here so the read and
 * the submit can never drift apart.
 */
export function invoicePaymentsPath(invoiceType: 'sale' | 'purchase', invoiceId: string): string {
  return invoiceType === 'sale' ? salePaymentsPath(invoiceId) : purchasePaymentsPath(invoiceId)
}

/**
 * Build the record-payment context request URL (GET
 * /api/{sales|purchases}/{id}/payment-context) — the action-scoped read
 * fetched when the user actually opens the record-payment dialog.
 */
export function paymentContextPath(invoiceType: 'sale' | 'purchase', invoiceId: string): string {
  const base = invoiceType === 'sale' ? SALES_PATH : PURCHASES_PATH
  return `${base}/${invoiceId}/payment-context`
}

// The payment submission bodies (declared by their owning domains in
// batch 4a) and the paginated register envelope are re-exported beside the
// domain they belong to so domain consumers can import the whole payments
// wire surface from one place.
export type { SalePaymentRequestBody } from '../sales/contracts'
export type { PurchasePaymentRequestBody } from '../purchases/contracts'
export type { PaginatedResponse }
