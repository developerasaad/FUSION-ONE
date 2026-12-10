// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Proforma mutations — the Go API's transactional create/update/void
 * endpoints (MOBILE PLATFORM BINDING). The canonical request-body types,
 * the application parameter shapes and the endpoint identities/path builders
 * live in @fusion-one/core (domains/proformas/contracts.ts) and are shared
 * with the web target; this module is the Expo application's apiFetch
 * binding layer (the mobile mirror of the web target's
 * features/proformas/mutations.ts).
 *
 * Totals are computed SERVER-SIDE inside the create/update endpoints; the
 * client sends only the commercial facts (party, date, discount, the quoted
 * lines with their quoted prices, the PROPOSED free-text trade-ins). A
 * quotation carries no money movement, no inventory effects and no
 * accounting effects until it is converted (the sales create endpoint in
 * proforma mode — see features/sales/mutations.convertProforma). Business
 * rejections arrive as ApiError with the friendly server message in the
 * envelope — they propagate to the screens untouched.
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
