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
  SALES_PATH,
  buildTradeInPayload,
  salePaymentsPath,
  type CreateSaleParams,
  type CreateSaleRequestBody,
  type CreateSaleResponse,
  type CreateSaleResult,
  type ReceivePaymentParams,
  type SalePaymentRequestBody,
} from '@fusion-one/core'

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
