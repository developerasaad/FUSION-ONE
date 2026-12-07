// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Direct list-row invoice actions — the ONE behavior layer shared by every
 * invoice list (Sales, Purchases, Proformas, and any future list).
 *
 * Each action executes directly against the row's invoice — it never routes
 * through the invoice detail page:
 *
 *   savePdf          → the canonical document-action layer
 *                      (useInvoiceDocumentActions.save → downloadInvoicePdf)
 *   share            → the canonical document-action layer
 *                      (useInvoiceDocumentActions.share → shareInvoicePdf)
 *   print            → the canonical document-action layer
 *                      (useInvoiceDocumentActions.print → printInvoicePdf)
 *   shareViaWhatsApp → the Message System's durable send intent (POST
 *                      /api/message/send/{sale|purchase|proforma}/:id — a
 *                      202 queued job; the shared manual-send layer observes
 *                      the durable job over SSE and reports only its
 *                      truthful terminal outcome)
 *
 * `shareViaWhatsApp` and `share` are deliberately separate actions with
 * separate implementations: WhatsApp delivery is backend-owned (data,
 * message, PDF and transport by reference), while native share hands the
 * browser-side PDF file to the platform share sheet. Neither ever invokes
 * the other.
 *
 * The document actions (savePdf/share/print) are THIN adapters over
 * useInvoiceDocumentActions — the SAME canonical action implementation the
 * invoice detail sidebar uses — so the list dropdown and the detail
 * sidebar can never drift apart. List rows carry no document version, so
 * their acquisitions take the pipeline's ETag-revalidation path (the
 * newest cached artifact is proven current before use).
 */
import { useCallback } from 'react'
import type { InvoiceType } from './types'
import { useInvoiceDocumentActions, type InvoiceDocumentTarget } from './useInvoiceDocumentActions'
import { sendPurchaseInvoice, sendProformaInvoice, sendSaleInvoice } from '@/platform/messaging/http'
import { useManualMessageSend } from '@/features/messaging/useManualMessageSend'
import { friendlySendFailure } from '@/features/messaging/whatsappErrors'
import { useToast } from '@/components/ui/Toast'

export interface InvoiceQuickAction {
  invoiceId: string
  invoiceType: InvoiceType
  billNumber: string
}

export function useInvoiceQuickActions() {
  const { error } = useToast()
  const manualSend = useManualMessageSend('Invoice')
  // The SAME canonical document-action layer the invoice detail sidebar
  // uses — the list dropdown and the sidebar share one implementation.
  const documentActions = useInvoiceDocumentActions()

  /** The list-row document target (no version — list rows carry none). */
  const documentTarget = useCallback(
    (target: InvoiceQuickAction): InvoiceDocumentTarget => ({
      invoiceId: target.invoiceId,
      invoiceType: target.invoiceType,
    }),
    [],
  )

  const savePdf = useCallback(
    async (target: InvoiceQuickAction) => {
      await documentActions.save(documentTarget(target))
    },
    [documentActions, documentTarget],
  )

  const shareViaWhatsApp = useCallback(
    async (target: InvoiceQuickAction) => {
      try {
        // Durable send intent — the backend creates/claims the job; delivery
        // happens server-side and the terminal outcome arrives via the SSE
        // observation (no queue-time success claim).
        const send =
          target.invoiceType === 'sale'
            ? sendSaleInvoice
            : target.invoiceType === 'purchase'
              ? sendPurchaseInvoice
              : sendProformaInvoice
        await manualSend.send(
          () => send(target.invoiceId),
          { target: { refType: target.invoiceType, refId: target.invoiceId } },
        )
      } catch (cause) {
        error('WhatsApp send failed', friendlySendFailure(cause, 'Unable to send invoice'))
      }
    },
    [manualSend, error],
  )

  const share = useCallback(
    async (target: InvoiceQuickAction) => {
      await documentActions.share(documentTarget(target))
    },
    [documentActions, documentTarget],
  )

  const print = useCallback(
    async (target: InvoiceQuickAction) => {
      await documentActions.print(documentTarget(target))
    },
    [documentActions, documentTarget],
  )

  return { savePdf, shareViaWhatsApp, share, print }
}
