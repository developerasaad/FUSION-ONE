// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Sales mutations — the Go API's transactional endpoints (MOBILE PLATFORM
 * BINDING). The canonical request-body types, the endpoint identities and
 * path builders, and the pure trade-in payload derivation live in
 * @fusion-one/core (domains/sales/contracts.ts) and are shared with the web
 * target; this module is the Expo application's apiFetch binding layer.
 *
 * All monetary totals (total / trade-in credit / final total / due) are
 * computed SERVER-SIDE inside the create/update endpoints; the client sends
 * only the commercial facts (items with prices, trade-in devices, discount,
 * payment) and displays its own provisional math for UX. Business
 * rejections arrive as ApiError with the friendly server message in the
 * envelope — they propagate to the screens untouched.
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

// ── Convert a proforma into a sale (the ONE canonical path, proforma mode) ───

/**
 * The proforma→sale conversion: ONE atomic business operation of the sales
 * create endpoint in proforma mode (POST /api/sales with `proforma_id`).
 * The commercial content (party, quoted items, quoted prices, discount)
 * comes from the DATABASE; the client supplies only the conversion-time
 * decisions — the fulfillment mapping for legacy free-text lines, the
 * ACTUAL trade-in devices received, and the payment. Everything happens in
 * one server transaction: the sale is created, linked to the quotation, and
 * the quotation is marked converted (never a parallel sale creation).
 */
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
  return { saleId: data.sale_id, billNumber: data.bill_number }
}

// ── Create sale (normal mode) ───────────────────────────────────────────────

export async function createSale(params: CreateSaleParams): Promise<CreateSaleResult> {
  const { partyId, date, selectedItems, tradeIns, discount, paid, bankAccountId, paymentModeId } =
    params

  // No `financial_year_id` is sent: the backend derives the single open
  // year itself (the FY-agnostic data architecture). The RPC rejects the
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
}

// ── Update sale (the canonical atomic edit — prices, date, discount) ───────

/**
 * PUT /api/sales/{id} — per-item sold prices + the header facts (date,
 * discount) in ONE atomic server transaction; every total is recomputed
 * server-side. The mobile mirror of the web target's updateSale: the
 * commercial content only — the backend re-validates the year, the paid
 * amount and every price authoritatively.
 */
export async function updateSale(params: UpdateSaleParams): Promise<void> {
  const { saleId, date, discount, items } = params
  const body: UpdateSaleRequestBody = {
    date,
    discount,
    items: items.map((i) => ({ sale_item_id: i.sale_item_id, sold_price: i.sold_price })),
  }
  await apiFetch<{ ok: boolean }>(saleDetailPath(saleId), { method: 'PUT', body })
}

// ── Cancel sale (one atomic RPC — restock + reversal + trade-in handling) ───

/**
 * POST /api/sales/{id}/cancel — the ONE atomic cancellation (items back to
 * stock, received payments reversed in the ledger, trade-ins handled). The
 * response carries the RESOLD trade-in list for the Action Required warning:
 * those devices' auto-purchase bills were cancelled and need proper purchase
 * records (the createTradeInPurchaseBill recovery below).
 */
export function cancelSale(saleId: string): Promise<CancelSaleResult> {
  return apiFetch<CancelSaleResult>(saleCancelPath(saleId), { method: 'POST', body: {} })
}

// ── Delete sale (guarded hard delete — one atomic RPC) ────────────────────

/**
 * DELETE /api/sales/{id} — the guarded hard delete (204 on success). The
 * server's own eligibility (unpaid, every trade-in back in stock) travels
 * on the compact detail's actions.delete; the client only presents the
 * action when the server allows it.
 */
export async function deleteSale(saleId: string): Promise<void> {
  await apiFetch<void>(saleDetailPath(saleId), { method: 'DELETE' })
}

// ── Recovery bill for a resold trade-in (the cancel flow's action) ───────

/**
 * POST /api/purchases/recovery-bills — creates the supplier bill that
 * documents a resold trade-in's acquisition (the cancel flow's Action
 * Required recovery). Returns the created bill number for the notice.
 */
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
