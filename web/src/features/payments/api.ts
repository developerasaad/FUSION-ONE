// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * payments/api.ts — the invoice payment-history query, the payment action
 * context, the server-paginated payments REGISTER and the account-history
 * ledger (WEB PLATFORM BINDING).
 *
 * The Payments dialog loads ONE invoice/bill's payment rows through the
 * established application data architecture — the same apiFetch client and
 * query conventions as every other feature module. The AGGREGATE paid/due
 * state is NOT recomputed here: it comes from the authoritative
 * sales.paid/due (purchases.paid/due) row the detail page already holds.
 * The payment ACTION context is the server-owned business contract for
 * recording a payment: eligibility + reason, the amount bound, the
 * admissible date window, and the banking pickers — ONE request the
 * PaymentDialog renders; the client reconstructs none of it.
 *
 * Unified application milestone 2 (batch 4b): the canonical wire types
 * (InvoicePaymentRow, PaymentRow, the PaymentContext family, the minimal
 * PaymentMode display type), the endpoint identities and path builders and
 * the register page size moved to @fusion-one/core
 * (domains/payments/contracts.ts); the account-history path builder moved
 * with the accounts domain it belongs to (domains/accounts/contracts.ts).
 * This module re-exports them so existing web consumer paths stay stable
 * during the staged consumer migration; the hooks below are the web query
 * bindings only.
 */
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import {
  ACCOUNT_HISTORY_KEY,
  INVOICE_PAYMENTS_KEY,
  PAYMENT_CONTEXT_KEY,
  PAYMENTS_PAGE_KEY,
  accountHistoryPath,
  invoicePaymentsPath,
  paymentContextPath,
  paymentsRegisterPath,
  type InvoicePaymentRow,
  type InvoicePaymentsResponse,
  type PaginatedResponse,
  type PaymentContext,
  type PaymentRow,
} from '@fusion-one/core'
import type { TransactionRow } from '@/features/accounts/api'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export {
  PAYMENTS_PAGE_SIZE,
  PAYMENTS_PATH,
  accountHistoryPath,
  invoicePaymentsPath,
  paymentContextPath,
  paymentsRegisterPath,
} from '@fusion-one/core'
export type {
  InvoicePaymentRow,
  InvoicePaymentsResponse,
  PaymentContext,
  PaymentContextAccount,
  PaymentContextMode,
  PaymentContextOpenYear,
  PaymentMode,
  PaymentRow,
  PurchasePaymentRequestBody,
  SalePaymentRequestBody,
} from '@fusion-one/core'

export const invoicePaymentsKeys = {
  list: (invoiceType: 'sale' | 'purchase', invoiceId: string) =>
    [...INVOICE_PAYMENTS_KEY, invoiceType, invoiceId] as const,
}

/** ALL payments recorded against one invoice/bill, oldest first — including
 *  the initial payment made during invoice/bill creation. */
export function useInvoicePayments(invoiceType: 'sale' | 'purchase', invoiceId: string, enabled = true) {
  return useQuery({
    queryKey: invoicePaymentsKeys.list(invoiceType, invoiceId),
    enabled,
    queryFn: async ({ signal }): Promise<InvoicePaymentRow[]> => {
      const path = invoicePaymentsPath(invoiceType, invoiceId)
      const { payments } = await apiFetch<InvoicePaymentsResponse>(path, { signal })
      // The to-one FK embeds arrive as single objects (never arrays).
      return payments
    },
    staleTime: 10_000,
  })
}

export const paymentContextKeys = {
  detail: (invoiceType: 'sale' | 'purchase', invoiceId: string) =>
    [...PAYMENT_CONTEXT_KEY, invoiceType, invoiceId] as const,
}

/** The payment action context for one invoice/bill — fetched when the user
 *  actually opens the record-payment dialog (action-scoped, Phase 1) and
 *  consumed as the single source of the business constraints (Phase 2b). */
export function usePaymentContext(
  invoiceType: 'sale' | 'purchase',
  invoiceId: string | null | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: paymentContextKeys.detail(invoiceType, invoiceId ?? ''),
    enabled: enabled && !!invoiceId,
    queryFn: async ({ signal }): Promise<PaymentContext> =>
      apiFetch<PaymentContext>(paymentContextPath(invoiceType, invoiceId!), { signal }),
    staleTime: 0,
  })
}

export const paymentsKeys = {
  /** The paginated payments register. Keyed by direction (in/out), the
   *  explicit historical FY (null for normal operation — the backend
   *  resolves the open year) + the server search text. Cursor state lives
   *  inside the infinite query. */
  page: (direction: 'in' | 'out', fy: string | null, search: string) =>
    [...PAYMENTS_PAGE_KEY, { direction, fy, search }] as const,
  /** The paginated account-history ledger. Keyed by the bank account id +
   *  the explicit historical FY. The `account-history` prefix matches the
   *  invalidation helper's prefix. */
  history: (bankAccountId: string, fy: string | null) =>
    [...ACCOUNT_HISTORY_KEY, { bankAccountId, fy }] as const,
}

/**
 * usePaymentsRegister — the bounded, server-paginated payments register
 * for ONE direction (in or out).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the
 * FY list merely to construct this request). `search` is the server-side
 * search text (matches the party name or the referenced bill number).
 * Cursor pagination is handled by TanStack infinite query; the shared
 * `useInfiniteListPagination` derives the list state.
 */
export function usePaymentsRegister(direction: 'in' | 'out', fy: string | null, search: string) {
  return useInfiniteQuery({
    queryKey: paymentsKeys.page(direction, fy, search),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<PaymentRow>>(paymentsRegisterPath(direction, fy, search, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

/**
 * useAccountHistory — the bounded, server-paginated ledger for ONE bank
 * account under the effective financial year (newest first).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year). `bankAccountId` is the account whose
 * ledger is read. `options.enabled` gates fetching (e.g. only when the
 * history modal is open) — defaults to `!!bankAccountId`.
 */
export function useAccountHistory(
  bankAccountId: string | null,
  fy: string | null,
  options?: { enabled?: boolean },
) {
  const enabled = options?.enabled ?? !!bankAccountId
  return useInfiniteQuery({
    queryKey: paymentsKeys.history(bankAccountId ?? '', fy),
    enabled,
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<TransactionRow>>(
        accountHistoryPath(bankAccountId ?? '', fy, pageParam),
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}
