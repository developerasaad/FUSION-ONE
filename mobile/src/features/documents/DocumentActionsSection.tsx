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
 *   - WEB (the Expo web verification target): all four document actions are
 *     REAL — preview embeds the artifact (preview.web.tsx), save is a
 *     browser download, share is the Web Share API with files (download
 *     fallback), print is the artifact-frame print (actions.web.ts).
 *   - NATIVE: NO delivery module is in this build's dependency set (the
 *     PDF renderer + file/share/print modules are the next-build
 *     requirement), so the four document actions render as the honest
 *     capability note — never fake buttons.
 *   - WhatsApp send is REAL on BOTH targets: it is the backend-owned
 *     messaging action (a durable 202 job the existing messaging surface
 *     observes to its truthful terminal outcome — data, message, PDF and
 *     transport are all server-side), and never a client artifact handoff.
 */
import { useCallback, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Download, FileText, MessageCircle, Printer, Share2 } from 'lucide-react-native'

import { alertDialog } from '@/platform/confirm'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_DISABLED } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { StatusBadge } from '@/ui/StatusBadge'
import { useManualMessageSend, friendlySendFailure } from '@/features/messaging/use-manual-send'
import {
  sendProformaInvoice,
  sendPurchaseInvoice,
  sendSaleInvoice,
} from '@/features/messaging/api'
import { invoicePdfFilename, type InvoiceType } from './artifact'
import {
  DOCUMENT_ACTIONS_AVAILABLE,
  DOCUMENT_ACTIONS_NOTE,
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

/** One clearly-disabled honest capability row — a real indication of the
 *  platform limit, never a fake button: no press behavior, the muted
 *  "Native build" badge beside the honest label. */
function NativeUnavailableRow({ label }: { label: string }) {
  return (
    <View style={styles.nativeRow} accessibilityLabel={`${label} — arrives with the native document batch`}>
      <Text numberOfLines={1} style={styles.nativeRowLabel}>
        {label}
      </Text>
      <StatusBadge tone="neutral">Native build</StatusBadge>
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

  const filename = invoicePdfFilename(artifact.billNumber ?? billNumber ?? `${invoiceType}-invoice`)

  const messageOf = (cause: unknown, fallback: string) =>
    cause instanceof Error && cause.message ? cause.message : fallback

  const handleSave = useCallback(async () => {
    if (!artifact.blob) return
    setIsSaving(true)
    try {
      await saveInvoiceArtifactPdf(artifact.blob, filename)
    } catch (cause) {
      alertDialog({ title: 'Save failed', message: messageOf(cause, 'The PDF could not be saved.') })
    } finally {
      setIsSaving(false)
    }
  }, [artifact.blob, filename])

  const handleShare = useCallback(async () => {
    if (!artifact.blob) return
    setIsSharing(true)
    try {
      await shareInvoiceArtifactPdf(artifact.blob, filename)
    } catch (cause) {
      alertDialog({ title: 'Share failed', message: messageOf(cause, 'The PDF could not be shared.') })
    } finally {
      setIsSharing(false)
    }
  }, [artifact.blob, filename])

  const handlePrint = useCallback(async () => {
    if (!artifact.blob) return
    setIsPrinting(true)
    try {
      await printInvoiceArtifactPdf(artifact.blob, filename)
    } catch (cause) {
      alertDialog({ title: 'Print unavailable', message: messageOf(cause, 'The PDF could not be printed.') })
    } finally {
      setIsPrinting(false)
    }
  }, [artifact.blob, filename])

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

  // Nothing renderable, nothing to act on — the section's parent heading
  // already states the renderability truth.
  if (!renderable) return null

  const acquiring = artifact.status === 'loading'
  const artifactError = artifact.status === 'error' ? artifact.error : null

  return (
    <View style={styles.section}>
      {DOCUMENT_ACTIONS_AVAILABLE ? (
        <>
          {/* The artifact actions — all four operate on the SAME acquired
              canonical artifact (version-threaded, zero second fetches). */}
          <View style={styles.actionRow}>
            <View style={styles.actionCell}>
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
            </View>
            <View style={styles.actionCell}>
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
            </View>
          </View>
          <View style={styles.actionRow}>
            <View style={styles.actionCell}>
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
            </View>
            <View style={styles.actionCell}>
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
            </View>
          </View>
        </>
      ) : (
        // The honest native capability limit — no delivery module exists in
        // this build's dependency set; the note says exactly what arrives
        // with the next build. Never fake buttons.
        <>
          <NativeUnavailableRow label={`Preview ${noun.toLowerCase()} PDF`} />
          <NativeUnavailableRow label={`Save ${noun.toLowerCase()} PDF`} />
          <NativeUnavailableRow label={`Share ${noun.toLowerCase()} PDF`} />
          <NativeUnavailableRow label={`Print ${noun.toLowerCase()} PDF`} />
          <Text style={styles.nativeNote}>{DOCUMENT_ACTIONS_NOTE}</Text>
        </>
      )}

      {/* The acquisition failure of the pipeline (first-load errors — the
          server's own message; the retry re-runs the pipeline). */}
      {artifactError != null ? (
        <View style={styles.errorBlock}>
          <Text accessibilityRole="alert" style={styles.errorText}>
            {artifactError}
          </Text>
          <Button title="Retry" variant="outline" onPress={artifact.refresh} />
        </View>
      ) : null}

      {/* The backend-owned WhatsApp send — real on BOTH targets; the
          messaging pipeline owns data, message, PDF and transport. */}
      <Button
        title={isWhatsAppSending ? 'Sending…' : 'Send on WhatsApp'}
        variant="outline"
        icon={MessageCircle}
        onPress={() => void handleWhatsApp()}
        loading={isWhatsAppSending}
        accessibilityHint="Queues the backend-owned WhatsApp delivery of the PDF"
      />

      {/* The preview surface — the same acquired artifact, embedded as a
          document viewer (web) / the honest capability notice (native). */}
      <ArtifactPreviewSheet
        visible={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
        title={filename}
        blob={artifact.blob}
        mime="application/pdf"
        status={artifact.status}
        error={artifact.error}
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
  nativeNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    padding: SPACE.md,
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
})
