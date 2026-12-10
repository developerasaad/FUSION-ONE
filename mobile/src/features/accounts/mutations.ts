// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Account mutations — the Go API's transactional funds movements and the
 * banking-setup CRUD (MOBILE PLATFORM BINDING). The canonical params,
 * request-body types and endpoint identities live in @fusion-one/core
 * (domains/accounts/contracts.ts + domains/settings/contracts.ts) and are
 * shared with the web target; this module is the Expo application's
 * apiFetch binding layer (the mobile mirror of the web target's
 * features/accounts/mutations.ts + the AccountsPage's inline CRUD calls).
 *
 * FUNDS MOVEMENTS (add funds / transfers) post no payment-register row and
 * touch no party's dues — the §45 invalidation split (invalidateAccountFunds
 * refreshes balances + the account ledger only). The backend requires the
 * open financial year (the id rides the caller's resolved-FY echo) and
 * enforces the same validations with the exact reference error texts in the
 * ApiError envelope.
 *
 * BANKING SETUP (account create/rename, payment-mode create/remove) is the
 * owner-only management surface of the accounts workspace: the server
 * provisions created accounts as non-cash (cash accounts come only from
 * the store setup) and enforces accounts.write authoritatively.
 */
import { apiFetch } from '@/platform/api/client'
import {
  ACCOUNT_ADD_FUNDS_PATH,
  ACCOUNT_TRANSFER_FUNDS_PATH,
  BANK_ACCOUNTS_PATH,
  PAYMENT_MODES_PATH,
  bankAccountUpdatePath,
  paymentModeDeletePath,
  type AddFundsParams,
  type AddFundsRequestBody,
  type AddFundsResponse,
  type BankAccountCreateBody,
  type BankAccountUpdateBody,
  type PaymentModeCreateBody,
  type TransferFundsParams,
  type TransferFundsRequestBody,
  type TransferFundsResponse,
} from '@fusion-one/core'

// ── Funds movements (the §45 split — balances + ledger only) ────────────────

/** POST /api/accounts/add-funds — add money to an account in the open year.
 *  Returns the created fund entry's id (the web binding's contract). */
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

/** POST /api/accounts/transfer-funds — move money between two accounts in the
 *  open year. Returns the created transfer's id (the web binding's
 *  contract). */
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

// ── Banking setup CRUD (the owner-only management surface) ───────────────────

/** POST /api/bank-accounts — create a (non-cash) bank account. The server
 *  provisions the account as non-cash: the product's only account-creation
 *  path (cash accounts come from the store setup). */
export async function createBankAccount(name: string): Promise<void> {
  const body: BankAccountCreateBody = { name }
  await apiFetch<{ id: string }>(BANK_ACCOUNTS_PATH, { method: 'POST', body })
}

/** PUT /api/bank-accounts/{id} — rename a bank account (the only account
 *  edit the product exposes; there is no account delete). */
export async function renameBankAccount(bankAccountId: string, name: string): Promise<void> {
  const body: BankAccountUpdateBody = { name }
  await apiFetch<{ ok: boolean }>(bankAccountUpdatePath(bankAccountId), {
    method: 'PUT',
    body,
  })
}

/** POST /api/payment-modes — create a payment mode bound to its bank
 *  account. */
export async function createPaymentMode(bankAccountId: string, name: string): Promise<void> {
  const body: PaymentModeCreateBody = { bank_account_id: bankAccountId, name }
  await apiFetch<{ id: string }>(PAYMENT_MODES_PATH, { method: 'POST', body })
}

/** DELETE /api/payment-modes/{id} — remove a payment mode (204 No Content on
 *  success). */
export async function deletePaymentMode(paymentModeId: string): Promise<void> {
  await apiFetch<void>(paymentModeDeletePath(paymentModeId), { method: 'DELETE' })
}
