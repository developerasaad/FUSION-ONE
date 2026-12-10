// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * accounts/api.ts — the shared banking pickers (MOBILE PLATFORM BINDING).
 *
 * GET /api/bank-accounts and GET /api/payment-modes are the single cached
 * source of the account/mode pickers (the sale editor's payment section and
 * the record-payment sheet render them from the payment context there; the
 * editor ALSO offers the shared directories — the same dual source the web
 * editor composes: the context embed inside the receive-payment dialog, the
 * cached directories inside the create editor). The canonical wire types,
 * endpoint identities and cache identities (BANK_ACCOUNTS_KEY,
 * PAYMENT_MODES_KEY) live in @fusion-one/core and are shared with the web
 * target; this module is the Expo application's TanStack binding only.
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  BANK_ACCOUNTS_KEY,
  BANK_ACCOUNTS_PATH,
  PAYMENT_MODES_KEY,
  PAYMENT_MODES_PATH,
  type BankAccountRow,
  type BankAccountsResponse,
  type PaymentModeRow,
  type PaymentModesResponse,
} from '@fusion-one/core'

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
