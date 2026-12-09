// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useInvoiceDocumentActions — the ONE canonical invoice document-action
 * layer (Save PDF · Share · Print).
 *
 * Every surface that offers the invoice document actions — the invoice
 * DETAIL SIDEBAR (Sale/Purchase/Proforma detail pages) and the list-row
 * DROPDOWN menus (via useInvoiceQuickActions, a thin adapter) — invokes
 * THIS hook's save/share/print. There are no per-surface action
 * implementations to drift apart: each action is a thin orchestration over
 * the same feature-level implementations —
 *
 *   save  → downloadInvoicePdf (download.ts — the ONE artifact pipeline)
 *   share → shareInvoicePdf    (share.ts — the native-share adapter)
 *   print → printInvoicePdf    (print.ts — the PDF.js print adapter)
 *
 * — which all acquire the artifact through the ONE acquisition ladder
 * (`buildInvoicePdf`: memory → in-flight dedupe → IndexedDB → backend).
 * UI components therefore never know backend PDF routes, IndexedDB
 * internals, ETag logic, Blob URL lifecycle, share capability details, or
 * print rendering mechanics.
 *
 * Version threading (the zero-network invariant): when the caller knows the
 * authoritative document version (the detail response's `document.version`),
 * it passes it in the target — the action then serves the artifact by
 * EXACT-VERSION lookup, so once the document viewer has acquired the
 * current PDF, Save/Share/Print resolve from cache with ZERO backend PDF
 * requests. Surfaces without a version (list rows) omit it and the
 * acquisition revalidates the newest cached artifact through the server's
 * ETag — the same ladder, a legitimately different input.
 *
 * Share's user-activation contract: `navigator.share()` must run within the
 * click's transient user activation, so the artifact must ALREADY be in
 * hand when the user presses Share. Detail pages therefore keep the Share
 * control disabled until the artifact is ready (`canShare`) and pass
 * `isArtifactReady` in the target; the action also guards defensively so a
 * premature invocation degrades to a clear toast instead of a broken
 * engine error.
 */
import { useCallback, useRef, useState } from 'react'
import type { InvoiceType } from './types'
import { downloadInvoicePdf } from './download'
import { printInvoicePdf } from './print'
import { shareInvoicePdf } from './share'
import { useToast } from '@/components/ui/Toast'

/** The document a document action targets. */
export interface InvoiceDocumentTarget {
  invoiceId: string
  invoiceType: InvoiceType
  /**
   * The authoritative canonical document version (the detail response's
   * `document.version`). Provided by detail surfaces — exact-version
   * serving, zero network after the viewer acquired the artifact. Absent
   * for list rows — the acquisition revalidates via the server's ETag.
   */
  version?: string | null
  /**
   * Whether the canonical artifact for the CURRENT version is already
   * acquired (the detail viewer is ready and not refreshing). Gates
   * share() — the native share sheet needs the click's transient user
   * activation, so the artifact must be in hand at click time, never
   * fetched after it.
   */
  isArtifactReady?: boolean
}

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

export function useInvoiceDocumentActions() {
  const { error } = useToast()
  const [isSaving, setIsSaving] = useState(false)
  const [isSharing, setIsSharing] = useState(false)
  const [isPrinting, setIsPrinting] = useState(false)

  /**
   * Save the invoice PDF (browser download). May acquire on click when the
   * artifact is not cached yet (a loading state is appropriate — a download
   * needs no user activation); with the version provided and the artifact
   * cached, it acts immediately with zero backend requests.
   */
  const save = useCallback(
    async (target: InvoiceDocumentTarget): Promise<void> => {
      setIsSaving(true)
      try {
        await downloadInvoicePdf(target.invoiceId, target.invoiceType, target.version ?? null)
      } catch (cause) {
        error('PDF Failed', messageOf(cause, 'Unable to generate the PDF.'))
      } finally {
        setIsSaving(false)
      }
    },
    [error],
  )

  /**
   * Share the invoice PDF through the platform's native share sheet. The
   * artifact must already be in hand (user activation) — detail surfaces
   * keep the Share control disabled until `canShare(target)` is true; this
   * guard turns a premature invocation into a clear toast instead of an
   * engine-level activation error.
   */
  const share = useCallback(
    async (target: InvoiceDocumentTarget): Promise<void> => {
      if (target.isArtifactReady === false) {
        error('Share Not Ready', 'The PDF is still loading — share opens automatically once it is ready.')
        return
      }
      setIsSharing(true)
      try {
        await shareInvoicePdf(target.invoiceId, target.invoiceType, target.version ?? null)
      } catch (cause) {
        error('Share Failed', messageOf(cause, 'Unable to share the invoice PDF.'))
      } finally {
        setIsSharing(false)
      }
    },
    [error],
  )

  /**
   * Print the invoice PDF: the print adapter renders the CURRENT
   * artifact's pages with pdf.js into a temporary print-only DOM and hands
   * the flow to `window.print()` — the application itself is excluded from
   * the print output by the adapter's print CSS. May acquire on click when
   * the artifact is not cached yet; with the version provided and the
   * artifact cached, the print flow opens immediately with zero backend
   * requests. Single-flight: a duplicate Print while preparation is active
   * is ignored (the surfaces also disable their Print controls on
   * `isPrinting` — this guard makes the action itself safe).
   */
  const printInFlightRef = useRef(false)
  const print = useCallback(
    async (target: InvoiceDocumentTarget): Promise<void> => {
      if (printInFlightRef.current) return
      printInFlightRef.current = true
      setIsPrinting(true)
      try {
        await printInvoicePdf(target.invoiceId, target.invoiceType, target.version ?? null)
      } catch (cause) {
        error('Print Failed', messageOf(cause, 'Unable to print the invoice.'))
      } finally {
        printInFlightRef.current = false
        setIsPrinting(false)
      }
    },
    [error],
  )

  /**
   * Whether the Share action is currently actionable for a target. Share
   * requires the artifact in hand at click time (transient user
   * activation) — surfaces use this to keep the Share control disabled
   * until the document viewer has the CURRENT artifact ready.
   */
  const canShare = useCallback(
    (target: InvoiceDocumentTarget | null | undefined): boolean => {
      return !!target && target.isArtifactReady === true
    },
    [],
  )

  return { save, share, print, canShare, isSaving, isSharing, isPrinting }
}
