// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — accounts domain contracts (shared core).
 *
 * The canonical wire types, request-body types, endpoint identities and
 * path builders of the accounts domain: the shared banking pickers (bank
 * accounts and payment modes — the single cached source, NOT
 * financial-year scoped), the FY-scoped account balances (the server-owned
 * credits-minus-debits fold — the client renders the values verbatim and
 * never folds ledger rows), the per-account transaction-history ledger
 * (the canonical /api/accounts/{id}/history route — REARCH-3 fixed the
 * historical /api/bank-accounts/{id}/history mismatch; one path only),
 * and the transactional add-funds / transfer-funds endpoints (flat
 * request bodies; an account FUNDS movement posts no payment-register row
 * and touches no party's dues — the §45 invalidation split).
 *
 * The `BankAccount` type moved here from web/src/features/types/common.ts;
 * every other symbol moved here from web/src/features/accounts/api.ts and
 * web/src/features/accounts/mutations.ts (unified application milestone 2,
 * batch 4b). Web re-exports keep existing consumer paths stable during the
 * staged migration; the web modules keep only the TanStack hooks, the
 * apiFetch bindings and the presentational label/formatting helpers.
 */

import type { FYContext, PaginatedResponse } from '../../query/pagination'

// ── Wire types ──────────────────────────────────────────────────────────────

/**
 * The application's bank-account shape (moved from
 * web/src/features/types/common.ts) — the display projection with the
 * optional FY balance the register cards render (the authoritative value
 * always comes from the server's summary fold).
 */
export interface BankAccount {
  id: string
  name: string
  is_cash: boolean
  balance?: number
}

/** One bank-account row — the shared pickers' shape (the Go API's one
 *  BankAccount type serves /api/bank-accounts, the payment context embed
 *  and the accounts register). The server's ordering is the established
 *  picker ordering (cash accounts first, then by name). */
export interface BankAccountRow {
  id: string
  name: string
  is_cash: boolean
}

/** The GET /api/bank-accounts response body. */
export interface BankAccountsResponse {
  accounts: BankAccountRow[]
}

/** One payment-mode row — the shared pickers' shape (the Go API's one
 *  PaymentMode type serves /api/payment-modes, the payment context embed
 *  and the accounts register). */
export interface PaymentModeRow {
  id: string
  bank_account_id: string
  name: string
}

/** The GET /api/payment-modes response body. */
export interface PaymentModesResponse {
  modes: PaymentModeRow[]
}

// ── Account balances (the FY-scoped server fold) ────────────────────────────

/** One account's authoritative FY balance (server-computed — the client
 *  never folds ledger rows; it only renders these values). */
export interface AccountBalanceRow {
  bank_account_id: string
  balance: number
}

/** The GET /api/accounts/summary response body — every account's balance
 *  under the effective financial year (0 for accounts with no activity in
 *  the year) plus the backend's resolved-FY echo. */
export interface AccountSummaryResponse {
  summary: AccountBalanceRow[]
  fy: FYContext
}

/** The account-balances result: the id → balance map (verbatim from the
 *  server's credits-minus-debits fold — no client-side arithmetic) plus
 *  the resolved FY echo (so the page can label what it is showing and
 *  derive read-only mode without any prior FY fetch). */
export interface AccountBalancesResult {
  balances: Record<string, number>
  fy: FYContext
}

// ── Transaction history (per-account, server-paginated) ──────────────────────

/** One ledger row of the account-history surface (the Go API's
 *  transaction wire row). */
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

// ── Funds movements (add funds / transfer funds) ─────────────────────────────

/** The application-side add-funds params (the established snake_case
 *  call-site vocabulary — the callers pass the wire names directly). */
export interface AddFundsParams {
  bank_account_id: string
  amount: number
  date: string
  notes?: string | null
  financial_year_id: string
}

/** The POST /api/accounts/add-funds request body (flat; the notes settle
 *  to null when absent). */
export interface AddFundsRequestBody {
  bank_account_id: string
  amount: number
  date: string
  notes: string | null
  financial_year_id: string
}

/** The POST /api/accounts/add-funds response body. */
export interface AddFundsResponse {
  fund_id: string
}

/** The application-side transfer-funds params. */
export interface TransferFundsParams {
  from_bank_account_id: string
  to_bank_account_id: string
  amount: number
  date: string
  notes?: string | null
  financial_year_id: string
}

/** The POST /api/accounts/transfer-funds request body (flat; the notes
 *  settle to null when absent). */
export interface TransferFundsRequestBody {
  from_bank_account_id: string
  to_bank_account_id: string
  amount: number
  date: string
  notes: string | null
  financial_year_id: string
}

/** The POST /api/accounts/transfer-funds response body. */
export interface TransferFundsResponse {
  transfer_id: string
}

// ── Endpoint identities ─────────────────────────────────────────────────────

/** GET (the accounts directory) — the shared bank-accounts picker read. */
export const BANK_ACCOUNTS_PATH = '/api/bank-accounts'

/** GET (the modes directory) — the shared payment-modes picker read. */
export const PAYMENT_MODES_PATH = '/api/payment-modes'

/** GET — the FY-scoped account-balances summary (the server fold). */
export const ACCOUNTS_SUMMARY_PATH = '/api/accounts/summary'

/**
 * Build the account-balances summary request URL. Parameter order is part
 * of the contract: fy (the explicit historical FY, omitted for normal
 * operation — the backend resolves the open year). The trailing `?` is
 * preserved exactly as the established request construction produced it
 * (the empty-params serialization is part of the wire identity).
 */
export function accountSummaryPath(fy: string | null): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  return `${ACCOUNTS_SUMMARY_PATH}?${params.toString()}`
}

/** The page size of the bounded, server-paginated account-history ledger
 *  (the same 25-row list density as the payments register — each domain
 *  declares its own page-size constant, per the established convention). */
export const ACCOUNT_HISTORY_PAGE_SIZE = 25

/**
 * Build one account's transaction-history request URL — the canonical
 * backend route (REARCH-3: /api/accounts/{id}/history, one path only).
 * Parameter order is part of the contract: fy (the explicit historical FY,
 * omitted for normal operation — the backend resolves the open year),
 * cursor (the keyset cursor, omitted on the first page), limit (always
 * the canonical page size). The backend orders rows newest first.
 */
export function accountHistoryPath(bankAccountId: string, fy: string | null, cursor: string): string {
  const params = new URLSearchParams()
  if (fy) params.set('fy', fy)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(ACCOUNT_HISTORY_PAGE_SIZE))
  return `/api/accounts/${bankAccountId}/history?${params.toString()}`
}

/** POST — add funds to an account (the account FUNDS movement; posts no
 *  payment-register row and touches no party's dues — the §45 split). */
export const ACCOUNT_ADD_FUNDS_PATH = '/api/accounts/add-funds'

/** POST — transfer funds between two accounts (same §45 split). */
export const ACCOUNT_TRANSFER_FUNDS_PATH = '/api/accounts/transfer-funds'

// ── Pure response derivations ───────────────────────────────────────────────

/**
 * Derive the account-balances result from the summary response body — the
 * ONE canonical derivation (pure mapping, no arithmetic: id → the
 * server-provided balance), so no application target re-implements the
 * fold-to-map boundary. The server's credits-minus-debits computation is
 * authoritative and stays in Go.
 */
export function accountBalancesFromBody(body: AccountSummaryResponse): AccountBalancesResult {
  const balances: Record<string, number> = {}
  for (const row of body.summary ?? []) balances[row.bank_account_id] = row.balance
  return { balances, fy: body.fy }
}

// The FY context and the paginated register envelope are re-exported beside
// the domain they belong to so domain consumers can import the whole
// accounts wire surface from one place.
export type { FYContext }
export type { PaginatedResponse }
