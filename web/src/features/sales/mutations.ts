// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Sales mutations — the Go API's transactional endpoints (atomic
 * multi-table writes). WEB PLATFORM BINDING: the canonical request-body
 * types, the endpoint identities and path builders, and the pure trade-in
 * payload derivation moved to @fusion-one/core (domains/sales/contracts.ts).
 * This module re-exports them so existing web consumer paths stay stable
 * during the staged consumer migration; what remains here is the apiFetch
 * binding layer.
 *
 * All monetary totals (total / trade-in credit / final total / due) are
 * computed SERVER-SIDE inside the create/update endpoints; the client sends
 * only the commercial facts (items with prices, trade-in devices,
 * discount, payment) and displays its own live math for UX. Business
 * rejections arrive as ApiError with the friendly server message in the
 * envelope — they propagate to the pages untouched.
 */
import { apiFetch } from '@/platform/api/client'
import {
  PURCHASE_RECOVERY_BILLS_PATH,
  SALES_PATH,
  buildTradeInPayload,
  saleCancelPath,
  saleDetailPath,
  salePaymentsPath,
  type CancelSaleResult,
  type ConvertProformaParams,
  type ConvertProformaRequestBody,
  type CreateSaleParams,
  type CreateSaleRequestBody,
  type CreateSaleResponse,
  type CreateSaleResult,
  type ReceivePaymentParams,
  type RecoveryBillRequestBody,
  type RecoveryBillResponse,
  type SalePaymentRequestBody,
  type UpdateSaleParams,
  type UpdateSaleRequestBody,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export { PURCHASE_RECOVERY_BILLS_PATH, SALES_PATH, buildTradeInPayload, saleCancelPath, saleDetailPath, salePaymentsPath } from '@fusion-one/core'
export type {
  CancelSaleResult,
  ConvertProformaFulfillment,
  ConvertProformaParams,
  CreateSaleItem,
  CreateSaleParams,
  CreateSaleResult,
  CreateTradeIn,
  ReceivePaymentParams,
  ResoldTradeIn,
  UpdateSaleParams,
} from '@fusion-one/core'

// ── Create sale (normal mode) ───────────────────────────────────────────────

export async function createSale(params: CreateSaleParams): Promise<CreateSaleResult> {
  const {
    partyId,
    date,
    selectedItems,
    tradeIns,
    discount,
    paid,
    bankAccountId,
    paymentModeId,
  } = params

  // No `financial_year_id` is sent: the backend derives the single open year
  // itself (the new FY-agnostic data architecture). The RPC rejects the
  // request when no year is open and re-validates the date against the
  // resolved year authoritatively.
  const body: CreateSaleRequestBody = {
    party_id: partyId,
    date,
    discount,
    paid,
    bank_account_id: bankAccountId,
    payment_mode_id: paymentModeId || null,
    items: selectedItems.map((item) => ({
      inventory_item_id: item.id,
      sold_price: Number(item.sold_price),
    })),
    trade_ins: buildTradeInPayload(tradeIns),
  }
  const data = await apiFetch<CreateSaleResponse>(SALES_PATH, { method: 'POST', body })
  // The transaction may have created a durable auto-send message job (when
  // auto-send is enabled). It is committed — the backend scheduler claims it
  // (the periodic poll is the fallback).

  return { saleId: data.sale_id, billNumber: data.bill_number }
}

// ── Convert a proforma into a sale (the ONE canonical path, proforma mode) ──
//
// The commercial content (party, quoted items, quoted prices, discount)
// comes from the DATABASE — the client supplies only the conversion-time
// decisions: the fulfillment mapping for legacy free-text lines, the
// ACTUAL trade-in devices received, and the payment. Everything happens
// in one atomic server transaction (lock → validate → create sale → link
// → convert).

export async function convertProforma(params: ConvertProformaParams): Promise<CreateSaleResult> {
  const { proformaId, date, items, tradeIns, paid, bankAccountId, paymentModeId } = params
  const body: ConvertProformaRequestBody = {
    proforma_id: proformaId,
    date,
    items: items.map((f) => ({
      proforma_item_id: f.proformaItemId,
      inventory_item_id: f.inventoryItemId,
    })),
    trade_ins: buildTradeInPayload(tradeIns),
    paid,
    bank_account_id: bankAccountId,
    payment_mode_id: paymentModeId,
  }
  const data = await apiFetch<CreateSaleResponse>(SALES_PATH, { method: 'POST', body })
  // Conversion may arm the sale's auto-send message job — its durable commit
  // fires the transactional notify trigger, which wakes the backend
  // automatically; no frontend action is needed.

  return { saleId: data.sale_id, billNumber: data.bill_number }
}

// ── Receive payment ─────────────────────────────────────────────────────────

export async function receivePayment(params: ReceivePaymentParams): Promise<void> {
  const { saleId, amount, date, bankAccountId, paymentModeId } = params
  const body: SalePaymentRequestBody = {
    amount,
    date,
    bank_account_id: bankAccountId,
    payment_mode_id: paymentModeId || null,
  }
  await apiFetch<{ ok: boolean }>(salePaymentsPath(saleId), { method: 'POST', body })
  // A durable auto-receipt message job may have been created inside the
  // transaction — its commit fires the transactional notify trigger, which
  // wakes the backend automatically (the recovery loop is the durable
  // fallback).
}

// ── Cancel sale ─────────────────────────────────────────────────────────────

export async function cancelSale(saleId: string): Promise<CancelSaleResult> {
  return apiFetch<CancelSaleResult>(saleCancelPath(saleId), { method: 'POST' })
}

// ── Delete sale ─────────────────────────────────────────────────────────────

export async function deleteSale(saleId: string): Promise<void> {
  // 204 No Content on success.
  await apiFetch<void>(saleDetailPath(saleId), { method: 'DELETE' })
}

// ── Create purchase bill for a resold trade-in (recovery) ───────────────────

export async function createTradeInPurchaseBill(
  saleId: string,
  tradeInId: string,
): Promise<string> {
  const body: RecoveryBillRequestBody = { sale_id: saleId, trade_in_id: tradeInId }
  const { bill_number } = await apiFetch<RecoveryBillResponse>(PURCHASE_RECOVERY_BILLS_PATH, {
    method: 'POST',
    body,
  })
  return bill_number
}

// ── Update sale (canonical atomic edit — prices, date, discount) ────────────

export async function updateSale(params: UpdateSaleParams): Promise<void> {
  const { saleId, date, discount, items } = params
  const body: UpdateSaleRequestBody = {
    date,
    discount,
    items: items.map((i) => ({ sale_item_id: i.sale_item_id, sold_price: i.sold_price })),
  }
  await apiFetch<{ ok: boolean }>(saleDetailPath(saleId), { method: 'PUT', body })
}
