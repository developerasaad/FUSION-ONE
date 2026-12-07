// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Purchase mutations — the Go API's transactional create/pay endpoints
 * (atomic counter + purchase + inventory + payments; payPurchase updates
 * the bill, the account ledger and the counters atomically).
 */
import { apiFetch, ApiError } from '@/platform/api/client'
import type { FinancialYear } from '@/features/types'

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

export interface CreatePurchaseItem {
  /**
   * Present ONLY on an existing-device line (Type A): the inventory
   * record this line documents the acquisition of. Identity comes from
   * the record; purchase_price is the confirmed supplier bill cost.
   * Absent on a new-device line (Type B) — the full phone details are
   * entered on the line. The distinction is explicit in the API payload;
   * the server never infers it from an IMEI lookup.
   */
  inventory_item_id?: string
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  purchase_price: string
  base_selling_price: string
}

export interface CreatePurchaseParams {
  partyId: string
  date: string
  items: CreatePurchaseItem[]
  /**
   * Client-side display math only — the server computes the authoritative
   * total/due from the line items (the payload never carries them).
   */
  total: number
  paid: number
  due: number
  bankAccountId: string
  paymentModeId: string
  /**
   * The financial year the purchase posts into. Absent in the new
   * architecture (the backend resolves the single open year itself); callers
   * that still resolve an explicit open year may pass it for legacy parity.
   */
  financialYear?: FinancialYear
}

export interface CreatePurchaseResult {
  purchaseId: string
  billNumber: string
}

export async function createPurchase(params: CreatePurchaseParams): Promise<CreatePurchaseResult> {
  const {
    partyId, date, items, paid,
    bankAccountId, paymentModeId, financialYear,
  } = params

  try {
    const data = await apiFetch<{ purchase_id: string; bill_number: string }>('/api/purchases', {
      method: 'POST',
      body: {
        party_id: partyId,
        date,
        paid,
        bank_account_id: bankAccountId,
        payment_mode_id: paymentModeId || null,
        // No financial_year_id in the new architecture — the backend resolves
        // the single open year itself. Legacy callers that pass an explicit
        // open year still send it (the backend accepts either).
        ...(financialYear ? { financial_year_id: financialYear.id } : {}),
        items: items.map((item) =>
          item.inventory_item_id
            ? {
                // Type A — existing device linkage.
                inventory_item_id: item.inventory_item_id,
                purchase_price: Number(item.purchase_price),
              }
            : {
                // Type B — genuinely new device (the original payload shape).
                brand: item.brand.trim(),
                model: item.model.trim(),
                imei: item.imei.trim(),
                ram_rom: item.ram_rom.trim(),
                color: item.color.trim(),
                purchase_price: Number(item.purchase_price),
                base_selling_price: Number(item.base_selling_price),
              },
        ),
      },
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

export interface PayPurchaseParams {
  purchaseId: string
  amount: number
  date: string
  bankAccountId: string
  paymentModeId: string | null
}

export async function payPurchase(params: PayPurchaseParams): Promise<void> {
  const { purchaseId, amount, date, bankAccountId, paymentModeId } = params
  await apiFetch<{ ok: boolean }>(`/api/purchases/${purchaseId}/payments`, {
    method: 'POST',
    body: {
      amount,
      date,
      bank_account_id: bankAccountId,
      payment_mode_id: paymentModeId || null,
    },
  })
  // A durable auto-receipt message job may have been created inside the
  // transaction — its commit fires the transactional notify trigger, which
  // wakes the backend automatically (the recovery loop is the durable
  // fallback).
}
