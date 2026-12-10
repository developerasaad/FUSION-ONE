// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * payments/api.ts — the payment action context, the invoice
 * payment-history reads and the server-paginated money register (MOBILE
 * PLATFORM BINDING).
 *
 * GET /api/{sales|purchases}/{id}/payment-context is the authoritative
 * record-payment contract (eligibility + reason, the amount bound, the
 * admissible date window and the banking pickers) — fetched when the user
 * actually opens the record-payment sheet (action-scoped) and consumed as
 * the single source of the business constraints; the client renders the
 * constraints and NEVER reconstructs the policy. GET
 * /api/{sales|purchases}/{id}/payments is the invoice's payment history
 * (oldest first, including the initial payment made during invoice
 * creation). GET /api/payments is the money register — ONE direction per
 * request (`in` received sales payments, `out` made purchase payments),
 * server-searched by party name or referenced bill number. The canonical
 * wire types, endpoint identities and path builders live in
 * @fusion-one/core and are shared with the web target; the hooks below
 * are the Expo application's TanStack bindings only.
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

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
  type TransactionRow,
} from '@fusion-one/core'

export const invoicePaymentsKeys = {
  list: (invoiceType: 'sale' | 'purchase', invoiceId: string) =>
    [...INVOICE_PAYMENTS_KEY, invoiceType, invoiceId] as const,
}

export const paymentContextKeys = {
  detail: (invoiceType: 'sale' | 'purchase', invoiceId: string) =>
    [...PAYMENT_CONTEXT_KEY, invoiceType, invoiceId] as const,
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
      return payments
    },
    staleTime: 10_000,
  })
}

/** The payment action context for one invoice/bill — fetched when the user
 *  actually opens the record-payment sheet (action-scoped). staleTime 0:
 *  every open re-reads the authoritative constraints. */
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

// ── The money register (server-paginated, one direction per request) ─────────

export const paymentsKeys = {
  /** The paginated payments register. Keyed by direction (in/out), the
   *  explicit historical FY (null for normal operation — the backend
   *  resolves the open year) + the server search text. Cursor state lives
   *  inside the infinite query. */
  page: (direction: 'in' | 'out', fy: string | null, search: string) =>
    [...PAYMENTS_PAGE_KEY, { direction, fy, search }] as const,
  /** The paginated account-history ledger. Keyed by the bank account id +
   *  the explicit historical FY (the same family the web binding keys —
   *  covered by the centralized invalidation map). */
  history: (bankAccountId: string, fy: string | null) =>
    [...ACCOUNT_HISTORY_KEY, { bankAccountId, fy }] as const,
}

/**
 * usePaymentsRegister — the bounded, server-paginated payments register
 * for ONE direction (in or out).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the FY
 * list merely to construct this request). `search` is the server-side
 * search text (matches the party name or the referenced bill number).
 * Cursor pagination is handled by TanStack infinite query; the shared
 * use-list-pagination hook derives the list state.
 */
export function usePaymentsRegister(direction: 'in' | 'out', fy: string | null, search: string) {
  return useInfiniteQuery({
    queryKey: paymentsKeys.page(direction, fy, search),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<PaymentRow>>(
        paymentsRegisterPath(direction, fy, search, pageParam),
        { signal },
      ),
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
 * ledger is read. `options.enabled` gates fetching (defaults to
 * `!!bankAccountId`).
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
