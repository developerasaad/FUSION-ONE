// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * DocumentActionsSection — the ONE canonical document-action surface of the
 * mobile application (the mirror of the web target's invoice sidebar: the
 * viewer + Save PDF · Share · Print, plus the backend-owned WhatsApp send).
 *
 * Every action operates on the SAME backend-generated canonical artifact,
 * acquired ONCE through the pipeline (useInvoiceArtifact over
 * buildInvoiceArtifact — memory cache, in-flight dedupe, the platform
 * durable tier, ETag revalidation): the preview shows it, Save downloads
 * it, Share hands its FILE to the platform sheet, Print prints its frame —
 * never a second fetch, never a client regeneration, never a screenshot.
 *
 * Platform honesty (the capability pair pattern the party-documents
 * upload adapter established):
 *   - NATIVE: all four document actions are REAL (the native document
 *     batch) — preview is the pdfium full-screen viewer, save is the
 *     Android Storage Access Framework Save-As flow, share is the system
 *     share panel with the PDF file, print is printAsync over the existing
 *     file (actions.ts / native-file.ts).
 *   - WEB (the Expo web verification target): all four are real through the
 *     .web variants (the embedded viewer, the browser download, the Web
 *     Share API, the artifact-frame print).
 *   - WhatsApp send is REAL on BOTH targets: it is the backend-owned
 *     messaging action (a durable 202 job the existing messaging surface
 *     observes to its truthful terminal outcome — data, message, PDF and
 *     transport are all server-side), and never a client artifact handoff.
 *
 * PERMANENT STRUCTURE (§9.2): the action section NEVER unmounts while the
 * document metadata resolves — the old `if (!renderable) return null`
 * removed the entire surface until renderability was established, which
 * violated the permanent-interface rule. The predefined actions stay
 * structurally present from the first frame; execution is disabled until
 * the operation is valid and the artifact in hand is the current version:
 *   - detail unresolved (version undefined) → the actions render disabled
 *     in their pending allocation (Preview carries the acquisition
 *     spinner); WhatsApp stays disabled (no execution on unresolved
 *     eligibility);
 *   - confirmed non-renderable (version null) → the actions stay
 *     disabled; the parent heading already states the renderability truth;
 *   - renderable + artifact ready → enabled; the artifact-staleness rule
 *     (§9.5) keeps an artifact of a superseded version visible but NOT
 *     exportable.
 *
 * FAILED REFRESHES ARE COMMUNICATED TRUTHFULLY (§9.5): the acquisition
 * error renders whenever the pipeline last failed — a failed refresh of
 * the SAME version keeps the in-hand artifact usable (stated so); a failed
 * refresh of a NEWER version leaves the old artifact visible but not
 * exportable (stated so, with its own Retry).
 */
import { useCallback, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Download, FileText, MessageCircle, Printer, Share2 } from 'lucide-react-native'

import { alertDialog } from '@/platform/confirm'
import { DANGER, FONT, SPACE, TEXT_DISABLED } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { useManualMessageSend, friendlySendFailure } from '@/features/messaging/use-manual-send'
import {
  sendProformaInvoice,
  sendPurchaseInvoice,
  sendSaleInvoice,
} from '@/features/messaging/api'
import { invoicePdfFilename, type InvoiceType } from './artifact'
import {
  DOCUMENT_ACTIONS_AVAILABLE,
  DOCUMENT_SAVE_AVAILABLE,
  DOCUMENT_SHARE_AVAILABLE,
  DOCUMENT_PRINT_AVAILABLE,
  printInvoiceArtifactPdf,
  saveInvoiceArtifactPdf,
  shareInvoiceArtifactPdf,
} from './actions'
import { ArtifactPreviewSheet, DOCUMENT_PREVIEW_AVAILABLE } from './preview'
import { useInvoiceArtifact } from './use-invoice-artifact'

export interface DocumentActionsSectionProps {
  /** The business document id (the sale/purchase/proforma id). */
  invoiceId: string
  /** The rendered-artifact kind (the documents endpoint's vocabulary). */
  invoiceType: InvoiceType
  /**
   * The authoritative canonical document version from the detail response
   * (`document.version`). `undefined` while the detail is unresolved;
   * `null` when the backend reports the document is not currently
   * renderable (the acquisition still runs so the surface can show the
   * server's own error).
   */
  version: string | null | undefined
  /** Whether the detail response carries a renderable document. */
  renderable: boolean
  /** The document noun for the action labels ('Invoice' | 'Bill' | 'Quotation'). */
  noun: string
  /** The row's bill number — the artifact filename fallback. */
  billNumber: string | null
}

/** One clearly-disabled honest capability row — a real indication of a
 *  per-transport platform limit (never a fake button): no press
 *  behavior, the muted badge beside the honest label. */
function TransportUnavailableRow({ label }: { label: string }) {
  return (
    <View style={styles.nativeRow} accessibilityLabel={`${label} — not available on this platform`}>
      <Text numberOfLines={1} style={styles.nativeRowLabel}>
        {label}
      </Text>
    </View>
  )
}

export function DocumentActionsSection({
  invoiceId,
  invoiceType,
  version,
  renderable,
  noun,
  billNumber,
}: DocumentActionsSectionProps) {
  // The WhatsApp send is the backend-owned messaging action — real on both
  // targets; the durable 202 job is observed by the existing messaging
  // surface (the neutral queued feedback belongs to this button, the
  // truthful terminal outcome arrives as the platform notice).
  const whatsappSend = useManualMessageSend(noun)
  const [isWhatsAppSending, setIsWhatsAppSending] = useState(false)

  // The ONE acquisition — runs only when the platform can consume the
  // artifact AND the detail reports a renderable document; every action
  // below consumes exactly this acquired artifact.
  const artifact = useInvoiceArtifact(
    invoiceId,
    invoiceType,
    version,
    renderable && (DOCUMENT_ACTIONS_AVAILABLE || DOCUMENT_PREVIEW_AVAILABLE),
  )

  const [isPreviewOpen, setIsPreviewOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isSharing, setIsSharing] = useState(false)
  const [isPrinting, setIsPrinting] = useState(false)

  // §9.2: the detail's resolve state distinguishes the pending metadata
  // (version undefined — the detail response is still in flight) from the
  // confirmed non-renderable document (version null / renderable false).
  const detailUnresolved = version === undefined
  const whatsappDisabled = detailUnresolved || !renderable

  const filename = invoicePdfFilename(artifact.billNumber ?? billNumber ?? `${invoiceType}-invoice`)

  const messageOf = (cause: unknown, fallback: string) =>
    cause instanceof Error && cause.message ? cause.message : fallback

  const handleSave = useCallback(async () => {
    if (!artifact.bytes) return
    setIsSaving(true)
    try {
      await saveInvoiceArtifactPdf(artifact.bytes, filename)
    } catch (cause) {
      alertDialog({ title: 'Save failed', message: messageOf(cause, 'The PDF could not be saved.') })
    } finally {
      setIsSaving(false)
    }
  }, [artifact.bytes, filename])

  const handleShare = useCallback(async () => {
    if (!artifact.bytes) return
    setIsSharing(true)
    try {
      await shareInvoiceArtifactPdf(artifact.bytes, filename)
    } catch (cause) {
      alertDialog({ title: 'Share failed', message: messageOf(cause, 'The PDF could not be shared.') })
    } finally {
      setIsSharing(false)
    }
  }, [artifact.bytes, filename])

  const handlePrint = useCallback(async () => {
    if (!artifact.bytes) return
    setIsPrinting(true)
    try {
      await printInvoiceArtifactPdf(artifact.bytes, filename)
    } catch (cause) {
      alertDialog({ title: 'Print unavailable', message: messageOf(cause, 'The PDF could not be printed.') })
    } finally {
      setIsPrinting(false)
    }
  }, [artifact.bytes, filename])

  const handleWhatsApp = useCallback(async () => {
    if (isWhatsAppSending) return
    setIsWhatsAppSending(true)
    try {
      const send =
        invoiceType === 'sale'
          ? sendSaleInvoice
          : invoiceType === 'purchase'
            ? sendPurchaseInvoice
            : sendProformaInvoice
      // Durable send intent — 202 + jobId; the observation reports only the
      // truthful terminal outcome (never a queue-time success claim).
      await whatsappSend.send(() => send(invoiceId), {
        target: { refType: invoiceType, refId: invoiceId },
      })
    } catch (cause) {
      alertDialog({
        title: `${noun} send failed`,
        message: friendlySendFailure(cause, `Unable to send the ${noun.toLowerCase()}.`),
      })
    } finally {
      setIsWhatsAppSending(false)
    }
  }, [invoiceId, invoiceType, noun, isWhatsAppSending, whatsappSend])

  const acquiring = artifact.status === 'loading'
  // §9.5: the acquisition error renders for BOTH first-load failures and
  // failed refreshes — a refresh failure is communicated truthfully,
  // never swallowed behind status 'ready'.
  const artifactError = artifact.error
  // Whether the artifact in hand is still the CURRENT version's (a
  // superseded artifact stays visible but not exportable).
  const artifactIsCurrent = artifact.isReady

  return (
    <View style={styles.section}>
      {/* The artifact actions — all four operate on the SAME acquired
          canonical artifact (version-threaded, zero second fetches).
          A platform that cannot deliver ONE transport renders its honest
          row (a per-transport gate), never a fake button. */}
      <View style={styles.actionRow}>
        <View style={styles.actionCell}>
          {DOCUMENT_ACTIONS_AVAILABLE || DOCUMENT_PREVIEW_AVAILABLE ? (
            <Button
              title="Preview"
              variant="outline"
              icon={FileText}
              onPress={() => setIsPreviewOpen(true)}
              loading={acquiring}
              disabled={!artifact.isReady}
              fullWidth
              accessibilityHint="Opens the PDF preview"
            />
          ) : (
            <TransportUnavailableRow label="Preview PDF" />
          )}
        </View>
        <View style={styles.actionCell}>
          {DOCUMENT_SAVE_AVAILABLE ? (
            <Button
              title="Save PDF"
              variant="outline"
              icon={Download}
              onPress={() => void handleSave()}
              loading={isSaving}
              disabled={!artifact.isReady || isSharing || isPrinting}
              fullWidth
              accessibilityHint="Downloads the PDF"
            />
          ) : (
            <TransportUnavailableRow label="Save PDF" />
          )}
        </View>
      </View>
      <View style={styles.actionRow}>
        <View style={styles.actionCell}>
          {DOCUMENT_SHARE_AVAILABLE ? (
            <Button
              title="Share"
              variant="outline"
              icon={Share2}
              onPress={() => void handleShare()}
              loading={isSharing}
              // Share is activation-bound: the platform share sheet needs
              // the artifact IN HAND at press time.
              disabled={!artifact.isReady || isSaving || isPrinting}
              fullWidth
              accessibilityHint="Opens the platform share sheet with the PDF file"
            />
          ) : (
            <TransportUnavailableRow label="Share" />
          )}
        </View>
        <View style={styles.actionCell}>
          {DOCUMENT_PRINT_AVAILABLE ? (
            <Button
              title="Print"
              variant="outline"
              icon={Printer}
              onPress={() => void handlePrint()}
              loading={isPrinting}
              disabled={!artifact.isReady || isSaving || isSharing}
              fullWidth
              accessibilityHint="Opens the print dialog for the PDF"
            />
          ) : (
            <TransportUnavailableRow label="Print" />
          )}
        </View>
      </View>

      {/* The acquisition failure of the pipeline (§9.5 — rendered for
          first-load failures AND failed refreshes alike): the server's own
          message with the truthful context line (same-version: the in-hand
          artifact stays usable; superseded version: it is no longer
          exportable) and the retry that re-runs the pipeline. */}
      {artifactError != null ? (
        <View style={styles.errorBlock}>
          <Text accessibilityRole="alert" style={styles.errorText}>
            {artifactError}
          </Text>
          <Text style={styles.errorContext}>
            {artifactIsCurrent
              ? 'The document update failed — the version in hand remains available.'
              : 'The latest document version could not be loaded.'}
          </Text>
          <Button title="Retry" variant="outline" onPress={artifact.refresh} />
        </View>
      ) : null}

      {/* The backend-owned WhatsApp send — real on BOTH targets; the
          messaging pipeline owns data, message, PDF and transport. Disabled
          while the document metadata is unresolved or the document is
          confirmed non-renderable (§9.2 — no execution before eligibility). */}
      <Button
        title={isWhatsAppSending ? 'Sending…' : 'Send on WhatsApp'}
        variant="outline"
        icon={MessageCircle}
        onPress={() => void handleWhatsApp()}
        loading={isWhatsAppSending}
        disabled={whatsappDisabled}
        accessibilityHint="Queues the backend-owned WhatsApp delivery of the PDF"
      />

      {/* The preview surface — the same acquired artifact, embedded as a
          document viewer. A superseded-version artifact (§9.5) stays
          viewable but its transport row is gated (stale) — it is never
          exported as the latest version. */}
      <ArtifactPreviewSheet
        visible={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
        title={filename}
        bytes={artifact.bytes}
        mime="application/pdf"
        status={artifact.status}
        error={artifact.error}
        stale={!artifactIsCurrent}
        onRetry={artifact.refresh}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  section: {
    gap: SPACE.md,
  },
  actionRow: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  actionCell: {
    flex: 1,
  },
  nativeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    minHeight: 44,
    opacity: 0.6,
  },
  nativeRowLabel: {
    flexShrink: 1,
    fontSize: FONT.body,
    color: TEXT_DISABLED,
  },
  errorBlock: {
    gap: SPACE.sm,
    alignItems: 'center',
  },
  errorText: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  errorContext: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
})
