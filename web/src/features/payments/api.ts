// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Invoice payment-history queries + the payment action context, the
 * server-paginated payments REGISTER, and the account-history ledger
 * (cookie-session reads via the Go API).
 *
 * The Payments dialog loads ONE invoice/bill's payment rows through the
 * established application data architecture — the same apiFetch client and
 * query conventions as every other feature module. The AGGREGATE paid/due
 * state is NOT recomputed here: it comes from the authoritative
 * sales.paid/due (purchases.paid/due) row the detail page already holds.
 *
 * The payment ACTION context (Phase 2b) is the server-owned business
 * contract for recording a payment: eligibility + reason, the amount
 * bound, the admissible date window (the same semantics the mutations
 * enforce), and the banking pickers — ONE request the PaymentDialog
 * renders; the client reconstructs none of it.
 *
 * The payments register (`usePaymentsRegister`) and the account-history
 * ledger (`useAccountHistory`) are the backend-authoritative list reads
 * — server-paginated (keyset cursor) + server-side search (where the
 * backend supports it). `fy` is the explicit historical FY id (null for
 * normal operation — the backend resolves the open year itself and
 * echoes the resolved `FYContext` in every page response).
 */
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { PaginatedResponse } from '@/features/financial-year/api'
import type { TransactionRow } from '@/features/accounts/api'

/** One payment row as the Payments dialog presents it. */
export interface InvoicePaymentRow {
  id: string
  amount: string | number
  date: string
  payment_modes?: { name: string } | null
  bank_accounts?: { name: string } | null
}

export const invoicePaymentsKeys = {
  list: (invoiceType: 'sale' | 'purchase', invoiceId: string) =>
    ['invoice-payments', invoiceType, invoiceId] as const,
}

/** ALL payments recorded against one invoice/bill, oldest first — including
 *  the initial payment made during invoice/bill creation. */
export function useInvoicePayments(invoiceType: 'sale' | 'purchase', invoiceId: string, enabled = true) {
  return useQuery({
    queryKey: invoicePaymentsKeys.list(invoiceType, invoiceId),
    enabled,
    queryFn: async ({ signal }): Promise<InvoicePaymentRow[]> => {
      const path =
        invoiceType === 'sale'
          ? `/api/sales/${invoiceId}/payments`
          : `/api/purchases/${invoiceId}/payments`
      const { payments } = await apiFetch<{ payments: InvoicePaymentRow[] }>(path, { signal })
      // The to-one FK embeds arrive as single objects (never arrays).
      return payments
    },
    staleTime: 10_000,
  })
}

/** The single open financial year's scope, as the payment context carries it. */
export interface PaymentContextOpenYear {
  id: string
  start_date: string
  end_date: string
}

/** One bank account row (the context's picker shape — same as accounts/api). */
export interface PaymentContextAccount {
  id: string
  name: string
  is_cash: boolean
}

/** One payment mode row (the context's picker shape). */
export interface PaymentContextMode {
  id: string
  bank_account_id: string
  name: string
}

/** The authoritative record-payment contract (GET
 *  /api/{sales|purchases}/{id}/payment-context). The reasons are stable
 *  contract values: cancelled | paid_in_full | no_open_year |
 *  empty_date_window. */
export interface PaymentContext {
  allowed: boolean
  reason?: string
  bill_number: string
  date: string
  total: number
  paid: number
  due: number
  status: string
  open_year: PaymentContextOpenYear | null
  maximum_amount: number
  minimum_date: string | null
  maximum_date: string | null
  business_date: string
  accounts: PaymentContextAccount[]
  payment_modes: PaymentContextMode[]
}

export const paymentContextKeys = {
  detail: (invoiceType: 'sale' | 'purchase', invoiceId: string) =>
    ['payment-context', invoiceType, invoiceId] as const,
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
    queryFn: async ({ signal }): Promise<PaymentContext> => {
      const path =
        invoiceType === 'sale'
          ? `/api/sales/${invoiceId}/payment-context`
          : `/api/purchases/${invoiceId}/payment-context`
      return apiFetch<PaymentContext>(path, { signal })
    },
    staleTime: 0,
  })
}

// ── Payments register (server-paginated, no FY discovery gate) ─────────────

/** One row of the payments register (covers BOTH directions — the server
 *  returns `sales` for `direction=in` and `purchases` for `direction=out`;
 *  the unused embed is simply absent). */
export interface PaymentRow {
  id: string
  amount: number
  date: string
  /** The paid bill's own FK (only one of `sale_id` / `purchase_id` is set
   *  per direction; both are tolerated for type-safety). */
  sale_id?: string
  purchase_id?: string
  parties?: { id: string; name: string | null } | null
  bank_accounts?: { name: string | null } | null
  payment_modes?: { name: string | null } | null
  sales?: { bill_number: string } | null
  purchases?: { bill_number: string } | null
}

export const paymentsKeys = {
  /** The paginated payments register. Keyed by direction (in/out), the
   *  explicit historical FY (null for normal operation — the backend
   *  resolves the open year) + the server search text. Cursor state lives
   *  inside the infinite query. */
  page: (direction: 'in' | 'out', fy: string | null, search: string) =>
    ['payments-page', { direction, fy, search }] as const,
  /** The paginated account-history ledger. Keyed by the bank account id +
   *  the explicit historical FY. The `account-history` prefix matches the
   *  invalidation helper's prefix. */
  history: (bankAccountId: string, fy: string | null) =>
    ['account-history', { bankAccountId, fy }] as const,
}

/** The page size for the payments register + account history. */
const PAYMENTS_PAGE_SIZE = 25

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
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      params.set('direction', direction)
      if (fy) params.set('fy', fy)
      if (search) params.set('search', search)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(PAYMENTS_PAGE_SIZE))
      return apiFetch<PaginatedResponse<PaymentRow>>(`/api/payments?${params.toString()}`, { signal })
    },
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
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(PAYMENTS_PAGE_SIZE))
      // The canonical backend route (REARCH-3 fixed the historical
      // /api/bank-accounts/{id}/history mismatch — the backend mounts
      // /api/accounts/{id}/history; one path only).
      return apiFetch<PaginatedResponse<TransactionRow>>(
        `/api/accounts/${bankAccountId}/history?${params.toString()}`,
        { signal },
      )
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}
