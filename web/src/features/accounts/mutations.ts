// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Account money mutations — the Go API's transactional add-funds /
 * transfer-funds endpoints (flat request bodies; both run under the
 * cookie session and enforce the same validations with the exact
 * reference error texts in the ApiError envelope).
 *
 * WEB PLATFORM BINDING: the canonical params/request-body/response types
 * and the endpoint identities moved to @fusion-one/core
 * (domains/accounts/contracts.ts). This module re-exports them so
 * existing web consumer paths stay stable during the staged consumer
 * migration; what remains here is the apiFetch binding layer.
 */
import { apiFetch } from '@/platform/api/client'
import {
  ACCOUNT_ADD_FUNDS_PATH,
  ACCOUNT_TRANSFER_FUNDS_PATH,
  type AddFundsParams,
  type AddFundsRequestBody,
  type AddFundsResponse,
  type TransferFundsParams,
  type TransferFundsRequestBody,
  type TransferFundsResponse,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export {
  ACCOUNT_ADD_FUNDS_PATH,
  ACCOUNT_TRANSFER_FUNDS_PATH,
} from '@fusion-one/core'
export type {
  AddFundsParams,
  AddFundsRequestBody,
  AddFundsResponse,
  TransferFundsParams,
  TransferFundsRequestBody,
  TransferFundsResponse,
} from '@fusion-one/core'

export async function addFunds(params: AddFundsParams): Promise<string> {
  const body: AddFundsRequestBody = {
    bank_account_id: params.bank_account_id,
    amount: params.amount,
    date: params.date,
    notes: params.notes ?? null,
    financial_year_id: params.financial_year_id,
  }
  const { fund_id } = await apiFetch<AddFundsResponse>(ACCOUNT_ADD_FUNDS_PATH, {
    method: 'POST',
    body,
  })
  return fund_id
}

export async function transferFunds(params: TransferFundsParams): Promise<string> {
  const body: TransferFundsRequestBody = {
    from_bank_account_id: params.from_bank_account_id,
    to_bank_account_id: params.to_bank_account_id,
    amount: params.amount,
    date: params.date,
    notes: params.notes ?? null,
    financial_year_id: params.financial_year_id,
  }
  const { transfer_id } = await apiFetch<TransferFundsResponse>(ACCOUNT_TRANSFER_FUNDS_PATH, {
    method: 'POST',
    body,
  })
  return transfer_id
}
