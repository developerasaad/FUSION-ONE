// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  ACCOUNT_ADD_FUNDS_PATH,
  ACCOUNT_HISTORY_PAGE_SIZE,
  ACCOUNT_TRANSFER_FUNDS_PATH,
  ACCOUNTS_SUMMARY_PATH,
  BANK_ACCOUNTS_PATH,
  PAYMENT_MODES_PATH,
  type AccountBalancesResult,
  accountBalancesFromBody,
  accountHistoryPath,
  accountSummaryPath,
  type AccountBalanceRow,
  type AccountSummaryResponse,
  type AddFundsRequestBody,
  type AddFundsResponse,
  type BankAccount,
  type BankAccountRow,
  type BankAccountsResponse,
  type PaymentModeRow,
  type PaymentModesResponse,
  type TransactionRow,
  type TransferFundsRequestBody,
  type TransferFundsResponse,
} from './contracts'

/** The resolved-FY echo the summary response carries (the
 *  accountBalances.test.tsx fixture). */
const FY_ECHO = {
  id: 'fy-1',
  start_date: '2025-04-01',
  end_date: '2026-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2025–26',
}

describe('accounts contracts — endpoint identities', () => {
  it('exposes the canonical banking/summary/history/funds endpoint identities', () => {
    expect(BANK_ACCOUNTS_PATH).toBe('/api/bank-accounts')
    expect(PAYMENT_MODES_PATH).toBe('/api/payment-modes')
    expect(ACCOUNTS_SUMMARY_PATH).toBe('/api/accounts/summary')
    expect(ACCOUNT_ADD_FUNDS_PATH).toBe('/api/accounts/add-funds')
    expect(ACCOUNT_TRANSFER_FUNDS_PATH).toBe('/api/accounts/transfer-funds')
  })

  it('keeps the canonical account-history page size', () => {
    expect(ACCOUNT_HISTORY_PAGE_SIZE).toBe(25)
  })
})

describe('accounts contracts — the summary request URL (request-URL equivalence)', () => {
  it('produces exactly the URLs the web balances tests pinned (trailing ? included)', () => {
    // accountBalances.test.tsx pins these exact request URLs: the empty-params
    // serialization keeps the trailing question mark the established inline
    // construction produced.
    expect(accountSummaryPath('fy-1')).toBe('/api/accounts/summary?fy=fy-1')
    expect(accountSummaryPath(null)).toBe('/api/accounts/summary?')
  })
})

describe('accounts contracts — the account-history request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced (fy, cursor, limit)', () => {
    expect(accountHistoryPath('bank-1', null, '')).toBe('/api/accounts/bank-1/history?limit=25')
    expect(accountHistoryPath('bank-1', 'fy-1', '')).toBe(
      '/api/accounts/bank-1/history?fy=fy-1&limit=25',
    )
    expect(accountHistoryPath('bank-1', null, 'cursor-9')).toBe(
      '/api/accounts/bank-1/history?cursor=cursor-9&limit=25',
    )
    expect(accountHistoryPath('bank-1', 'fy-2', 'cursor-1')).toBe(
      '/api/accounts/bank-1/history?fy=fy-2&cursor=cursor-1&limit=25',
    )
  })
})

describe('accounts contracts — the balances fold derivation', () => {
  it('maps summary rows to id → balance VERBATIM (no client-side arithmetic) and surfaces the FY echo', () => {
    // The accountBalances.test.tsx fixture: a negative balance and a zero
    // balance pass through untouched.
    const body: AccountSummaryResponse = {
      summary: [
        { bank_account_id: 'cash', balance: 300 },
        { bank_account_id: 'bank', balance: -1500.5 },
        { bank_account_id: 'idle', balance: 0 },
      ],
      fy: FY_ECHO,
    }
    const result: AccountBalancesResult = accountBalancesFromBody(body)
    expect(result.balances).toEqual({ cash: 300, bank: -1500.5, idle: 0 })
    expect(result.fy).toEqual(FY_ECHO)
  })

  it('settles a missing summary to the empty map at the boundary', () => {
    const result = accountBalancesFromBody({
      summary: undefined as unknown as AccountBalanceRow[],
      fy: FY_ECHO,
    })
    expect(result.balances).toEqual({})
    expect(result.fy).toBe(FY_ECHO)
  })
})

describe('accounts contracts — wire types', () => {
  it('accepts the banking directory responses the pickers consume', () => {
    const accounts: BankAccountsResponse = {
      accounts: [
        { id: 'acc-cash', name: 'Cash Box', is_cash: true },
        { id: 'acc-hdfc', name: 'HDFC Current', is_cash: false },
      ],
    }
    const modes: PaymentModesResponse = {
      modes: [{ id: 'mode-1', bank_account_id: 'acc-hdfc', name: 'UPI' }],
    }
    expect(accounts.accounts[0].is_cash).toBe(true)
    expect(modes.modes[0].bank_account_id).toBe('acc-hdfc')
  })

  it('keeps the register row and display projection shapes the pages consume', () => {
    const row: BankAccountRow = { id: 'acc-hdfc', name: 'HDFC Current', is_cash: false }
    const display: BankAccount = { id: 'acc-hdfc', name: 'HDFC Current', is_cash: false, balance: 1500 }
    const mode: PaymentModeRow = { id: 'mode-1', bank_account_id: 'acc-hdfc', name: 'UPI' }
    expect(display.balance).toBe(1500)
    expect(row.is_cash).toBe(false)
    expect(mode.name).toBe('UPI')
  })

  it('accepts the transaction ledger row the history surface serves', () => {
    const tx: TransactionRow = {
      id: 'tx-1',
      bank_account_id: 'acc-hdfc',
      payment_mode_id: 'mode-1',
      type: 'credit',
      amount: 2500,
      date: '2026-10-01',
      reference_type: 'sale',
      reference_id: 'sale-1',
      financial_year_id: 'fy-1',
      notes: 'Sale payment',
      transfer_group_id: null,
      created_at: '2026-10-01T10:00:00Z',
    }
    const transfer: TransactionRow = {
      ...tx,
      id: 'tx-2',
      type: 'debit',
      reference_type: 'transfer',
      transfer_group_id: 'tg-1',
      notes: null,
    }
    expect(tx.type).toBe('credit')
    expect(transfer.transfer_group_id).toBe('tg-1')
  })
})

describe('accounts contracts — the funds-movement request bodies', () => {
  it('accepts the exact add-funds wire body the web mutation built (absent notes settle to null)', () => {
    const body: AddFundsRequestBody = {
      bank_account_id: 'acc-cash',
      amount: 5000,
      date: '2027-04-06',
      notes: null,
      financial_year_id: 'fy-1',
    }
    expect(body).toEqual({
      bank_account_id: 'acc-cash',
      amount: 5000,
      date: '2027-04-06',
      notes: null,
      financial_year_id: 'fy-1',
    })
    const { fund_id }: AddFundsResponse = { fund_id: 'fund-1' }
    expect(fund_id).toBe('fund-1')
  })

  it('accepts the exact transfer-funds wire body and response', () => {
    const body: TransferFundsRequestBody = {
      from_bank_account_id: 'acc-hdfc',
      to_bank_account_id: 'acc-cash',
      amount: 2000,
      date: '2027-04-06',
      notes: 'Till top-up',
      financial_year_id: 'fy-1',
    }
    const { transfer_id }: TransferFundsResponse = { transfer_id: 'transfer-1' }
    expect(body.to_bank_account_id).toBe('acc-cash')
    expect(body.notes).toBe('Till top-up')
    expect(transfer_id).toBe('transfer-1')
  })
})
