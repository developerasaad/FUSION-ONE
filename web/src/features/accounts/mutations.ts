// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Account money mutations — the Go API's transactional add-funds /
 * transfer-funds endpoints (flat request bodies; both run under the
 * cookie session and enforce the same validations with the exact
 * reference error texts in the ApiError envelope).
 */
import { apiFetch } from '@/platform/api/client'

export async function addFunds(params: {
  bank_account_id: string
  amount: number
  date: string
  notes?: string | null
  financial_year_id: string
}): Promise<string> {
  const { fund_id } = await apiFetch<{ fund_id: string }>('/api/accounts/add-funds', {
    method: 'POST',
    body: {
      bank_account_id: params.bank_account_id,
      amount: params.amount,
      date: params.date,
      notes: params.notes ?? null,
      financial_year_id: params.financial_year_id,
    },
  })
  return fund_id
}

export async function transferFunds(params: {
  from_bank_account_id: string
  to_bank_account_id: string
  amount: number
  date: string
  notes?: string | null
  financial_year_id: string
}): Promise<string> {
  const { transfer_id } = await apiFetch<{ transfer_id: string }>('/api/accounts/transfer-funds', {
    method: 'POST',
    body: {
      from_bank_account_id: params.from_bank_account_id,
      to_bank_account_id: params.to_bank_account_id,
      amount: params.amount,
      date: params.date,
      notes: params.notes ?? null,
      financial_year_id: params.financial_year_id,
    },
  })
  return transfer_id
}
