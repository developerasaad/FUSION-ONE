// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Proforma mutations — the Go API's transactional create/update/void
 * endpoints (counter + invoice + items + proposed trade-ins; update
 * replaces lines wholesale; void is status-only). WEB PLATFORM BINDING: the
 * canonical request-body types, the application parameter shapes and the
 * endpoint identities/path builders moved to @fusion-one/core
 * (domains/proformas/contracts.ts, batch 4c). This module re-exports them
 * so existing web consumer paths stay stable during the staged consumer
 * migration; what remains here is the apiFetch binding layer.
 *
 * Totals are computed server-side; business rejections arrive as ApiError
 * with the friendly server message in the envelope.
 */
import { apiFetch } from '@/platform/api/client'
import {
  PROFORMAS_PATH,
  proformaDetailPath,
  proformaVoidPath,
  type CreateProformaParams,
  type CreateProformaRequestBody,
  type CreateProformaResponse,
  type CreateProformaResult,
  type UpdateProformaParams,
  type UpdateProformaRequestBody,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export type {
  CreateProformaParams,
  CreateProformaResult,
  ProformaProposedTradeIn,
  ProformaQuoteItem,
  UpdateProformaParams,
} from '@fusion-one/core'

// ── Create a quotation (counter + invoice + lines + proposed trade-ins) ─────

export async function createProforma(params: CreateProformaParams): Promise<CreateProformaResult> {
  const { partyId, date, discount, financialYear, items, tradeIns } = params
  const body: CreateProformaRequestBody = {
    party_id: partyId,
    date,
    discount,
    // No financial_year_id in the new architecture — the backend resolves
    // the single open year itself. Legacy callers that pass an explicit
    // open year still send it (the backend accepts either).
    ...(financialYear ? { financial_year_id: financialYear.id } : {}),
    items,
    trade_ins: tradeIns,
  }
  const data = await apiFetch<CreateProformaResponse>(PROFORMAS_PATH, {
    method: 'POST',
    body,
  })
  // A durable auto-send quotation message job may have been created inside
  // the transaction — its commit fires the transactional notify trigger,
  // which wakes the backend automatically (the recovery loop is the durable
  // fallback).

  return { proformaId: data.proforma_id, billNumber: data.bill_number }
}

// ── Edit an ACTIVE quotation (same invariants as create; the bill number
//    and the FY counter are preserved — a revision, not a new document) ──────

export async function updateProforma(params: UpdateProformaParams): Promise<void> {
  const { proformaId, partyId, date, discount, items, tradeIns } = params
  const body: UpdateProformaRequestBody = {
    party_id: partyId,
    date,
    discount,
    items,
    trade_ins: tradeIns,
  }
  await apiFetch<{ ok: boolean }>(proformaDetailPath(proformaId), {
    method: 'PUT',
    body,
  })
}

// ── Void an ACTIVE quotation (no inventory / payment / accounting effects) ──

export async function voidProforma(proformaId: string): Promise<void> {
  await apiFetch<{ ok: boolean }>(proformaVoidPath(proformaId), { method: 'POST' })
}
