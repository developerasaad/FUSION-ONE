// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * payments/api.ts — the payment action context and the invoice
 * payment-history reads (MOBILE PLATFORM BINDING).
 *
 * GET /api/{sales|purchases}/{id}/payment-context is the authoritative
 * record-payment contract (eligibility + reason, the amount bound, the
 * admissible date window and the banking pickers) — fetched when the user
 * actually opens the record-payment sheet (action-scoped) and consumed as
 * the single source of the business constraints; the client renders the
 * constraints and NEVER reconstructs the policy. GET
 * /api/{sales|purchases}/{id}/payments is the invoice's payment history
 * (oldest first, including the initial payment made during invoice
 * creation). The canonical wire types, endpoint identities and path
 * builders live in @fusion-one/core and are shared with the web target;
 * the hooks below are the Expo application's TanStack bindings only.
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  INVOICE_PAYMENTS_KEY,
  PAYMENT_CONTEXT_KEY,
  invoicePaymentsPath,
  paymentContextPath,
  type InvoicePaymentRow,
  type InvoicePaymentsResponse,
  type PaymentContext,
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
