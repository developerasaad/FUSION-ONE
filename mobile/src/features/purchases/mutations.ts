// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Purchase mutations — the Go API's transactional create/pay endpoints
 * (MOBILE PLATFORM BINDING). The canonical request-body types, the endpoint
 * identities and path builders, and the pure line-item payload derivation
 * live in @fusion-one/core (domains/purchases/contracts.ts) and are shared
 * with the web target; this module is the Expo application's apiFetch binding
 * layer plus the same user-facing error translation the web binding keeps.
 *
 * The create endpoint is transactional (atomic counter + purchase +
 * inventory + payments); payPurchase updates the bill, the account ledger
 * and the counters atomically. All monetary totals are computed SERVER-SIDE;
 * the client sends only the commercial facts (the line items with their
 * prices, the initial payment) and displays its own provisional math for UX.
 */
import { ApiError, apiFetch } from '@/platform/api/client'
import {
  PURCHASES_PATH,
  buildPurchaseItemsPayload,
  purchasePaymentsPath,
  type CreatePurchaseParams,
  type CreatePurchaseRequestBody,
  type CreatePurchaseResponse,
  type CreatePurchaseResult,
  type PayPurchaseParams,
  type PurchasePaymentRequestBody,
} from '@fusion-one/core'

/**
 * Map a failed purchase save to the message the user sees (the mobile mirror
 * of the web binding's mapPurchaseSaveError — same mapping, same copy).
 *
 * The Go API raises its business validations as request/rejection errors
 * whose envelope message is plain business language by contract: "IMEI on
 * item 1 is invalid: it must be exactly 15 digits", "IMEI … is already in
 * stock in the database.", "Date must be within the financial year (…)" —
 * those pass through verbatim. Anything else (network failures, internal
 * server errors, unexpected jargon) collapses to the generic save failure /
 * a clean reachability message so backend jargon never reaches the user.
 */
function mapPurchaseSaveError(err: unknown): string {
  if (err instanceof ApiError) {
    // Friendly server validation/business messages arrive verbatim in the
    // envelope — pass them through.
    if (err.code === 'P0001' || (err.status >= 400 && err.status < 500)) return err.message
    return 'Failed to save purchase.'
  }
  const message = err instanceof Error ? err.message : ''
  if (/network|fetch|timeout|Failed to fetch|TimeoutError|AbortError/i.test(message)) {
    return 'Could not reach the server. Check your connection and try again.'
  }
  return 'Failed to save purchase.'
}

export async function createPurchase(params: CreatePurchaseParams): Promise<CreatePurchaseResult> {
  const {
    partyId, date, items, paid,
    bankAccountId, paymentModeId, financialYear,
  } = params

  try {
    const body: CreatePurchaseRequestBody = {
      party_id: partyId,
      date,
      paid,
      bank_account_id: bankAccountId,
      payment_mode_id: paymentModeId || null,
      // No financial_year_id in the new architecture — the backend resolves
      // the single open year itself. Legacy callers that pass an explicit
      // open year still send it (the backend accepts either).
      ...(financialYear ? { financial_year_id: financialYear.id } : {}),
      // The ONE canonical Type A / Type B line-item mapping (shared core).
      items: buildPurchaseItemsPayload(items),
    }
    const data = await apiFetch<CreatePurchaseResponse>(PURCHASES_PATH, {
      method: 'POST',
      body,
    })
    return { purchaseId: data.purchase_id, billNumber: data.bill_number }
  } catch (err) {
    throw new Error(mapPurchaseSaveError(err))
  }
}

export async function payPurchase(params: PayPurchaseParams): Promise<void> {
  const { purchaseId, amount, date, bankAccountId, paymentModeId } = params
  const body: PurchasePaymentRequestBody = {
    amount,
    date,
    bank_account_id: bankAccountId,
    payment_mode_id: paymentModeId || null,
  }
  await apiFetch<{ ok: boolean }>(purchasePaymentsPath(purchaseId), {
    method: 'POST',
    body,
  })
}
