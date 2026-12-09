// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Sales mutations — the Go API's transactional endpoints (atomic
 * multi-table writes).
 *
 * All monetary totals (total / trade-in credit / final total / due) are
 * computed SERVER-SIDE inside the create/update endpoints; the client sends
 * only the commercial facts (items with prices, trade-in devices,
 * discount, payment) and displays its own live math for UX. Business
 * rejections arrive as ApiError with the friendly server message in the
 * envelope — they propagate to the pages untouched.
 */
import { apiFetch } from '@/platform/api/client'

// ── Create sale (normal mode) ───────────────────────────────────────────────

export interface CreateSaleItem {
  id: string
  sold_price: string
}

export interface CreateTradeIn {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  credit_value: string
  mrp: string
}

export interface CreateSaleParams {
  partyId: string
  date: string
  selectedItems: CreateSaleItem[]
  tradeIns: CreateTradeIn[]
  discount: number
  paid: number
  bankAccountId: string
  paymentModeId: string
}

export interface CreateSaleResult {
  saleId: string
  billNumber: string
}

/** Build the trade-in API payload — device/transaction facts only.
 *  Documents are NOT part of trade-ins; they belong exclusively to
 *  parties (see features/party-documents). */
function buildTradeInPayload(tradeIns: CreateTradeIn[]) {
  return tradeIns.map((ti) => ({
    brand: ti.brand,
    model: ti.model,
    imei: ti.imei,
    ram_rom: ti.ram_rom,
    color: ti.color,
    credit_value: Number(ti.credit_value),
    mrp: ti.mrp === '' ? null : Number(ti.mrp),
  }))
}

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
  const data = await apiFetch<{ sale_id: string; bill_number: string }>('/api/sales', {
    method: 'POST',
    body: {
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
    },
  })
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

export interface ConvertProformaFulfillment {
  proformaItemId: string
  inventoryItemId: string | null
}

export interface ConvertProformaParams {
  proformaId: string
  date: string
  items: ConvertProformaFulfillment[]
  tradeIns: CreateTradeIn[]
  paid: number
  bankAccountId: string
  paymentModeId: string | null
}

export async function convertProforma(params: ConvertProformaParams): Promise<CreateSaleResult> {
  const { proformaId, date, items, tradeIns, paid, bankAccountId, paymentModeId } = params
  const data = await apiFetch<{ sale_id: string; bill_number: string }>('/api/sales', {
    method: 'POST',
    body: {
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
    },
  })
  // Conversion may arm the sale's auto-send message job — its durable commit
  // fires the transactional notify trigger, which wakes the backend
  // automatically; no frontend action is needed.

  return { saleId: data.sale_id, billNumber: data.bill_number }
}

// ── Receive payment ─────────────────────────────────────────────────────────

export interface ReceivePaymentParams {
  saleId: string
  amount: number
  date: string
  bankAccountId: string
  paymentModeId: string | null
}

export async function receivePayment(params: ReceivePaymentParams): Promise<void> {
  const { saleId, amount, date, bankAccountId, paymentModeId } = params
  await apiFetch<{ ok: boolean }>(`/api/sales/${saleId}/payments`, {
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

// ── Cancel sale ─────────────────────────────────────────────────────────────

/** A resold trade-in reported by the cancel endpoint — device identity is
 *  read through Inventory by the server (single source of truth). */
export interface ResoldTradeIn {
  id: string
  sale_id: string
  inventory_item_id: string
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string | null
  credit_value: number
  mrp: number | null
  purchase_id: string | null
  status: string
}

export interface CancelSaleResult {
  resold: ResoldTradeIn[]
}

export async function cancelSale(saleId: string): Promise<CancelSaleResult> {
  return apiFetch<CancelSaleResult>(`/api/sales/${saleId}/cancel`, { method: 'POST' })
}

// ── Delete sale ─────────────────────────────────────────────────────────────

export async function deleteSale(saleId: string): Promise<void> {
  // 204 No Content on success.
  await apiFetch<void>(`/api/sales/${saleId}`, { method: 'DELETE' })
}

// ── Create purchase bill for a resold trade-in (recovery) ───────────────────

export async function createTradeInPurchaseBill(
  saleId: string,
  tradeInId: string,
): Promise<string> {
  const { bill_number } = await apiFetch<{ bill_number: string }>('/api/purchases/recovery-bills', {
    method: 'POST',
    body: { sale_id: saleId, trade_in_id: tradeInId },
  })
  return bill_number
}

// ── Update sale (canonical atomic edit — prices, date, discount) ────────────

export interface UpdateSaleParams {
  saleId: string
  date: string
  discount: number
  items: Array<{ sale_item_id: string; sold_price: number }>
}

export async function updateSale(params: UpdateSaleParams): Promise<void> {
  const { saleId, date, discount, items } = params
  await apiFetch<{ ok: boolean }>(`/api/sales/${saleId}`, {
    method: 'PUT',
    body: {
      date,
      discount,
      items: items.map((i) => ({ sale_item_id: i.sale_item_id, sold_price: i.sold_price })),
    },
  })
}
