// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * accounts/api.ts — the shared banking queries and the FY-scoped account
 * balances (WEB PLATFORM BINDING).
 *
 * Shared banking queries — the single cached source for bank accounts and
 * payment modes (fixes audit D1: five competing keys → one each). These
 * rows are NOT financial-year scoped, so the keys are not FY-keyed.
 *
 * The FY-scoped account balances (`useAccountBalances`) follow the
 * backend-authoritative data architecture: `fy` is the explicit
 * historical FY id (null for normal operation — the backend resolves the
 * open year itself and echoes the resolved `FYContext` in the response,
 * so the page can label what it is showing without any prior FY fetch).
 *
 * Unified application milestone 2 (batch 4b): the canonical wire types
 * (BankAccount, BankAccountRow, PaymentModeRow, AccountBalanceRow,
 * AccountBalancesResult, TransactionRow, the response envelopes), the
 * endpoint identities and path builders, the summary fold derivation and
 * the funds-movement body types moved to @fusion-one/core
 * (domains/accounts/contracts.ts). This module re-exports them so existing
 * web consumer paths stay stable during the staged consumer migration; the
 * hooks below are the web query bindings, and the label/formatting helpers
 * stay here (they are presentation, not wire contracts).
 */
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import {
  ACCOUNTS_PAGE_KEY,
  BANK_ACCOUNTS_KEY,
  BANK_ACCOUNTS_PATH,
  PAYMENT_MODES_KEY,
  PAYMENT_MODES_PATH,
  accountBalancesFromBody,
  accountSummaryPath,
  type AccountBalancesResult,
  type AccountSummaryResponse,
  type BankAccountRow,
  type BankAccountsResponse,
  type PaymentModeRow,
  type PaymentModesResponse,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export {
  ACCOUNT_ADD_FUNDS_PATH,
  ACCOUNT_HISTORY_PAGE_SIZE,
  ACCOUNT_TRANSFER_FUNDS_PATH,
  ACCOUNTS_SUMMARY_PATH,
  BANK_ACCOUNTS_PATH,
  PAYMENT_MODES_PATH,
  accountBalancesFromBody,
  accountHistoryPath,
  accountSummaryPath,
} from '@fusion-one/core'
export type {
  AccountBalanceRow,
  AccountBalancesResult,
  AccountSummaryResponse,
  AddFundsParams,
  AddFundsRequestBody,
  AddFundsResponse,
  BankAccount,
  BankAccountRow,
  BankAccountsResponse,
  PaymentModeRow,
  PaymentModesResponse,
  TransactionRow,
  TransferFundsParams,
  TransferFundsRequestBody,
  TransferFundsResponse,
} from '@fusion-one/core'

/**
 * `enabled` (default true) scopes fetching to when the data is actually
 * needed: pages whose forms are immediately visible fetch on mount, while
 * dialogs mounted CLOSED pass their `open` prop so no reference request
 * fires merely because a closed dialog component exists.
 */
export function useBankAccounts(enabled = true) {
  return useQuery({
    queryKey: BANK_ACCOUNTS_KEY,
    enabled,
    queryFn: async ({ signal }): Promise<BankAccountRow[]> => {
      // The server's ordering is the established picker ordering (cash
      // accounts first, then by name).
      const { accounts } = await apiFetch<BankAccountsResponse>(BANK_ACCOUNTS_PATH, { signal })
      return accounts
    },
    staleTime: 5 * 60 * 1000,
  })
}

export function usePaymentModes(enabled = true) {
  return useQuery({
    queryKey: PAYMENT_MODES_KEY,
    enabled,
    queryFn: async ({ signal }): Promise<PaymentModeRow[]> => {
      const { modes } = await apiFetch<PaymentModesResponse>(PAYMENT_MODES_PATH, { signal })
      return modes
    },
    staleTime: 5 * 60 * 1000,
  })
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
    queryKey: [...ACCOUNTS_PAGE_KEY, fy],
    queryFn: async ({ signal }): Promise<AccountBalancesResult> => {
      const body = await apiFetch<AccountSummaryResponse>(accountSummaryPath(fy), { signal })
      // Pure mapping (no arithmetic): id → the server-provided balance.
      return accountBalancesFromBody(body)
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
