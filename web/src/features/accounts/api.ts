// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { FYContext } from '@/features/financial-year/api'

/**
 * Shared banking queries — the single cached source for bank accounts and
 * payment modes (fixes audit D1: five competing keys → one each). These
 * rows are NOT financial-year scoped, so the keys are not FY-keyed.
 *
 * `enabled` (default true) scopes fetching to when the data is actually
 * needed: pages whose forms are immediately visible fetch on mount, while
 * dialogs mounted CLOSED pass their `open` prop so no reference request
 * fires merely because a closed dialog component exists.
 *
 * The FY-scoped account balances (`useAccountBalances`) follow the
 * backend-authoritative data architecture: `fy` is the explicit
 * historical FY id (null for normal operation — the backend resolves the
 * open year itself and echoes the resolved `FYContext` in the response,
 * so the page can label what it is showing without any prior FY fetch).
 */

export interface BankAccountRow {
  id: string
  name: string
  is_cash: boolean
}

export interface PaymentModeRow {
  id: string
  bank_account_id: string
  name: string
}

export function useBankAccounts(enabled = true) {
  return useQuery({
    queryKey: ['bank-accounts'],
    enabled,
    queryFn: async ({ signal }): Promise<BankAccountRow[]> => {
      // The server's ordering is the established picker ordering (cash
      // accounts first, then by name).
      const { accounts } = await apiFetch<{ accounts: BankAccountRow[] }>('/api/bank-accounts', { signal })
      return accounts
    },
    staleTime: 5 * 60 * 1000,
  })
}

export function usePaymentModes(enabled = true) {
  return useQuery({
    queryKey: ['payment-modes'],
    enabled,
    queryFn: async ({ signal }): Promise<PaymentModeRow[]> => {
      const { modes } = await apiFetch<{ modes: PaymentModeRow[] }>('/api/payment-modes', { signal })
      return modes
    },
    staleTime: 5 * 60 * 1000,
  })
}

/** One account's authoritative FY balance (server-computed — the client
 *  never folds ledger rows; it only renders these values). */
export interface AccountBalanceRow {
  bank_account_id: string
  balance: number
}

/** The useAccountBalances result: the id → balance map (verbatim from the
 *  server's credits-minus-debits fold — no client-side arithmetic) plus
 *  the resolved FY echo (so the page can label what it is showing and
 *  derive read-only mode without any prior FY fetch). */
export interface AccountBalancesResult {
  balances: Record<string, number>
  fy: FYContext
}

/**
 * FY-scoped account balances — the server-owned credits-minus-debits fold
 * (GET /api/accounts/summary). One request for every account; the query
 * key is the historical `['accounts-page', fyId]` so every existing
 * invalidation keeps working unchanged.
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself). The query has NO `enabled` gate:
 * a normal page request carries no `fy` and the backend resolves the
 * open year; the read fires from frame 1.
 */
export function useAccountBalances(fy: string | null) {
  return useQuery({
    queryKey: ['accounts-page', fy],
    queryFn: async ({ signal }): Promise<AccountBalancesResult> => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      const { summary, fy: fyEcho } = await apiFetch<{ summary: AccountBalanceRow[]; fy: FYContext }>(
        `/api/accounts/summary?${params.toString()}`,
        { signal },
      )
      // Pure mapping (no arithmetic): id → the server-provided balance.
      const balances: Record<string, number> = {}
      for (const row of summary ?? []) balances[row.bank_account_id] = row.balance
      return { balances, fy: fyEcho }
    },
  })
}

/** Transaction label/color helpers (verbatim port). Labels use the payment
 *  vocabulary — a transaction IS a payment ("receipt" is reserved for the
 *  receipt DOCUMENT, never used as a synonym for money received). */
export function getTransactionLabel(refType: string, txType: 'credit' | 'debit'): string {
  switch (refType) {
    case 'sale':
      return 'Sale Payment'
    case 'purchase':
      return 'Purchase Payment'
    case 'payment_in':
      return 'Payment Received'
    case 'payment_out':
      return 'Payment Made'
    case 'add_funds':
      return 'Funds Added'
    case 'transfer':
      return txType === 'debit' ? 'Transfer Out' : 'Transfer In'
    case 'opening_balance':
      return 'Opening Balance'
    case 'sale_cancelled':
      return 'Sale Cancelled Reversal'
    default:
      return refType
  }
}

export function getTransactionColor(_refType: string, txType: 'credit' | 'debit') {
  if (txType === 'credit')
    return {
      bg: 'bg-emerald-50',
      text: 'text-emerald-700',
      badge: 'bg-emerald-100 text-emerald-700',
    }
  return { bg: 'bg-rose-50', text: 'text-rose-700', badge: 'bg-rose-100 text-rose-700' }
}

// ── Formatting helpers (ported verbatim from the reference app) ─────────────

/** Clamp today's date into the FY range (shared by add-funds/transfer forms). */
export function clampToFinancialYear(fy: { start_date: string; end_date: string }): string {
  const today = new Date().toISOString().split('T')[0]
  if (today < fy.start_date) return fy.start_date
  if (today > fy.end_date) return fy.end_date
  return today
}

export function formatINR(val: number): string {
  return val.toLocaleString('en-IN', { minimumFractionDigits: 2 })
}

// ── Transaction history (per-account, server-paginated) ─────────────────────

/** One ledger row (the account-history surface — see useAccountHistory in
 *  features/payments/api.ts for the server-paginated read). */
export interface TransactionRow {
  id: string
  bank_account_id: string
  payment_mode_id: string | null
  type: 'credit' | 'debit'
  amount: number
  date: string
  reference_type: string
  reference_id: string
  financial_year_id: string
  notes: string | null
  transfer_group_id: string | null
  created_at: string
}
