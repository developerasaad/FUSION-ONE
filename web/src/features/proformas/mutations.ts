// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Proforma mutations — the Go API's transactional create/update/void
 * endpoints (counter + invoice + items + proposed trade-ins; update
 * replaces lines wholesale; void is status-only). Totals are computed
 * server-side; business rejections arrive as ApiError with the friendly
 * server message in the envelope.
 */
import { apiFetch } from '@/platform/api/client'
import type { FinancialYear } from '@/features/types'

/** A quoted line: a real in-stock Inventory Item + the quoted price
 *  (the snapshot the proforma preserves). */
export interface ProformaQuoteItem {
  inventory_item_id: string
  rate: number
}

/** A PROPOSED trade-in: a free-text commercial proposal. No inventory
 *  identity exists until the device is actually received at conversion. */
export interface ProformaProposedTradeIn {
  description: string
  qty: number | null
  rate: number
}

export interface CreateProformaParams {
  partyId: string
  date: string
  discount: number
  /**
   * The financial year the quotation posts into. Absent in the new
   * architecture (the backend resolves the single open year itself); callers
   * that still resolve an explicit open year may pass it for legacy parity.
   */
  financialYear?: FinancialYear
  items: ProformaQuoteItem[]
  tradeIns: ProformaProposedTradeIn[]
}

export interface CreateProformaResult {
  proformaId: string
  billNumber: string
}

export async function createProforma(params: CreateProformaParams): Promise<CreateProformaResult> {
  const { partyId, date, discount, financialYear, items, tradeIns } = params
  const data = await apiFetch<{ proforma_id: string; bill_number: string }>('/api/proformas', {
    method: 'POST',
    body: {
      party_id: partyId,
      date,
      discount,
      // No financial_year_id in the new architecture — the backend resolves
      // the single open year itself. Legacy callers that pass an explicit
      // open year still send it (the backend accepts either).
      ...(financialYear ? { financial_year_id: financialYear.id } : {}),
      items,
      trade_ins: tradeIns,
    },
  })
  // A durable auto-send quotation message job may have been created inside
  // the transaction — its commit fires the transactional notify trigger,
  // which wakes the backend automatically (the recovery loop is the durable
  // fallback).

  return { proformaId: data.proforma_id, billNumber: data.bill_number }
}

// ── Edit an ACTIVE quotation (same invariants as create; the bill number
//    and the FY counter are preserved — a revision, not a new document) ─────

export interface UpdateProformaParams {
  proformaId: string
  partyId: string
  date: string
  discount: number
  items: ProformaQuoteItem[]
  tradeIns: ProformaProposedTradeIn[]
}

export async function updateProforma(params: UpdateProformaParams): Promise<void> {
  const { proformaId, partyId, date, discount, items, tradeIns } = params
  await apiFetch<{ ok: boolean }>(`/api/proformas/${proformaId}`, {
    method: 'PUT',
    body: {
      party_id: partyId,
      date,
      discount,
      items,
      trade_ins: tradeIns,
    },
  })
}

// ── Void an ACTIVE quotation (no inventory / payment / accounting effects) ──

export async function voidProforma(proformaId: string): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/proformas/${proformaId}/void`, { method: 'POST' })
}
