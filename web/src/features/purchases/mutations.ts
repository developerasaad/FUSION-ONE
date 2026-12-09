// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Purchase mutations — the Go API's transactional create/pay endpoints
 * (atomic counter + purchase + inventory + payments; payPurchase updates
 * the bill, the account ledger and the counters atomically).
 *
 * WEB PLATFORM BINDING: the canonical request-body types, the endpoint
 * identities and path builders, and the pure line-item payload derivation
 * moved to @fusion-one/core (domains/purchases/contracts.ts). This module
 * re-exports them so existing web consumer paths stay stable during the
 * staged consumer migration; what remains here is the apiFetch binding and
 * the user-facing error translation.
 */
import { apiFetch, ApiError } from '@/platform/api/client'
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

// Stable re-exports (canonical definitions live in @fusion-one/core):
export { PURCHASES_PATH, buildPurchaseItemsPayload, purchasePaymentsPath } from '@fusion-one/core'
export type { CreatePurchaseItem, CreatePurchaseParams, CreatePurchaseResult, PayPurchaseParams } from '@fusion-one/core'

/**
 * Map a failed purchase save to the message the user sees.
 *
 * The Go API raises its business validations as request/rejection errors
 * whose envelope message is plain business language by contract: "IMEI on
 * item 1 is invalid: it must be exactly 15 digits", "IMEI … is already in
 * stock in the database.", "Date must be within the financial year (…)" —
 * those pass through verbatim (including any P0001-classified Postgres
 * rejections the server still surfaces). Anything else (network failures,
 * internal server errors, unexpected jargon) collapses to the generic save
 * failure / a clean reachability message so backend jargon never reaches
 * the user. Same mapping pattern as updateOwnDisplayName in
 * features/profile/display-name.ts.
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
      items: buildPurchaseItemsPayload(items),
    }
    const data = await apiFetch<CreatePurchaseResponse>(PURCHASES_PATH, {
      method: 'POST',
      body,
    })
    // A durable auto-send bill message job may have been created inside the
    // transaction — its commit fires the transactional notify trigger, which
    // wakes the backend automatically (the recovery loop is the durable
    // fallback).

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
  // A durable auto-receipt message job may have been created inside the
  // transaction — its commit fires the transactional notify trigger, which
  // wakes the backend automatically (the recovery loop is the durable
  // fallback).
}
