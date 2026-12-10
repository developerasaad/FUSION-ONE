// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * accounts/api.ts — the shared banking pickers, the FY-scoped account
 * balances and the per-account transaction-history presentation vocabulary
 * (MOBILE PLATFORM BINDING).
 *
 * GET /api/bank-accounts and GET /api/payment-modes are the single cached
 * source of the account/mode pickers (the sale editor's payment section and
 * the record-payment sheet render them from the payment context there; the
 * editor ALSO offers the shared directories — the same dual source the web
 * editor composes: the context embed inside the receive-payment dialog, the
 * cached directories inside the create editor). GET /api/accounts/summary
 * is the server-owned credits-minus-debits fold of every account's FY
 * balance (the client renders the values verbatim and never folds ledger
 * rows); the per-account ledger read itself (GET
 * /api/accounts/{id}/history) lives in the payments feature binding beside
 * its web counterpart. The canonical wire types, endpoint identities, path
 * builders and the pure fold derivation live in @fusion-one/core and are
 * shared with the web target; this module is the Expo application's
 * TanStack binding only, plus the same presentational label/clamp helpers
 * the web binding keeps.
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

// ── Query keys ──────────────────────────────────────────────────────────────

export const accountsKeys = {
  /** The FY-scoped account balances (the server fold). Keyed by the explicit
   *  historical FY (null for normal operation — the backend resolves the
   *  open year). The ['accounts-page'] prefix matches the invalidation
   *  helpers (both money and funds movements). */
  summary: (fy: string | null) => [...ACCOUNTS_PAGE_KEY, fy] as const,
}

// ── The shared banking directories (the pickers' single cached source) ───────

/** The cached bank-account directory (the server's ordering is the
 *  established picker ordering — cash accounts first, then by name). */
export function useBankAccounts(enabled = true) {
  return useQuery({
    queryKey: BANK_ACCOUNTS_KEY,
    enabled,
    queryFn: async ({ signal }): Promise<BankAccountRow[]> => {
      const { accounts } = await apiFetch<BankAccountsResponse>(BANK_ACCOUNTS_PATH, { signal })
      return accounts
    },
    staleTime: 5 * 60 * 1000,
  })
}

/** The cached payment-mode directory (the picker's mode rows). */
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

// ── The FY-scoped account balances (the server-owned fold) ──────────────────

/**
 * FY-scoped account balances — the server-owned credits-minus-debits fold
 * (GET /api/accounts/summary). One request for every account; the backend
 * echoes the resolved FYContext so the screen can label what it is showing
 * and derive the open-year/money-action eligibility without any prior FY
 * fetch. The query has NO `enabled` gate: a normal request carries no `fy`
 * and the backend resolves the open year; the read fires from frame 1.
 */
export function useAccountBalances(fy: string | null) {
  return useQuery({
    queryKey: accountsKeys.summary(fy),
    queryFn: async ({ signal }): Promise<AccountBalancesResult> => {
      const body = await apiFetch<AccountSummaryResponse>(accountSummaryPath(fy), { signal })
      // Pure mapping (no arithmetic): id → the server-provided balance.
      return accountBalancesFromBody(body)
    },
  })
}

// ── Transaction-history presentation (the web binding's verbatim port) ───────

/** The transaction label of the account-history rows (the payment
 *  vocabulary — a transaction IS a payment; "receipt" is reserved for the
 *  receipt DOCUMENT). The mobile mirror of the web binding's helper: the
 *  same stable label map over the backend's reference_type values. */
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

/** Clamp today's date into the FY range (the funds-movement sheets' date
 *  prefill — the backend re-validates the submitted date). The mobile
 *  mirror of the web binding's helper. */
export function clampToFinancialYear(fy: { start_date: string; end_date: string }): string {
  const today = new Date().toISOString().split('T')[0]
  if (today < fy.start_date) return fy.start_date
  if (today > fy.end_date) return fy.end_date
  return today
}
