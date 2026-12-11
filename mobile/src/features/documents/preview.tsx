// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * preview — the PDF/document preview surface of the mobile application
 * (NATIVE VARIANT): the full-screen document viewing experience.
 *
 * The preview CONTRACT: the viewer shows the SAME backend-generated
 * canonical artifact the other actions operate on — never a client
 * regeneration, never a screenshot, never an HTML approximation. The
 * acquired blob is written ONCE into the app-private delivery store
 * (native-file.ts) and the renderer consumes that exact file:
 *
 *   PDF   → react-native-pdf (pdfiumandroid's PDFView: continuous
 *           multi-page vertical scrolling, pinch-to-zoom + panning,
 *           fit-to-width initial presentation via fitPolicy=0, per-page
 *           rendering with view recycling).
 *   Image → the RN Image over the same delivery file (contain fit).
 *
 * The dedicated full-screen experience (never a multipage PDF inside a
 * small bottom sheet): the document header (title + identifier + the
 * readable page indicator + back navigation, Android Back included), the
 * full-viewport rendering area with correct safe-area handling, and a
 * compact Save / Share / Print action row that does not consume the
 * viewing area. Stable loading and error states, retry on acquisition
 * failure — and every transport consumes the exact bytes the viewer
 * displays (preview.web.tsx keeps the same interface with the REAL embed
 * viewer for the Expo web verification target).
 */
import { useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Image as RNImage,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import Pdf from 'react-native-pdf'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, FileText } from 'lucide-react-native'

import {
  BORDER,
  DANGER,
  FONT,
  SPACE,
  SURFACE_BACKGROUND,
  SURFACE_CARD,
  TEXT_DISABLED,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { writeDeliveryFile } from './native-file'
import {
  printInvoiceArtifactPdf,
  saveInvoiceArtifactPdf,
  shareInvoiceArtifactPdf,
} from './actions'

/** True on native — the full-screen viewer renders the real document. */
export const DOCUMENT_PREVIEW_AVAILABLE = true

export interface ArtifactPreviewSheetProps {
  visible: boolean
  onClose: () => void
  /** The artifact's display title (the canonical filename). */
  title: string
  /** The acquired artifact's exact bytes — what the renderer displays. */
  bytes: Uint8Array | null
  /** The artifact's MIME type ('application/pdf' or an image type). */
  mime: string
  /** 'loading' while the artifact is being acquired. */
  status: 'loading' | 'ready' | 'error'
  /** The acquisition failure message (rendered when status is 'error'). */
  error: string | null
  /** True when the artifact in hand is NOT the current document version
   *  (§9.5 — a superseded artifact stays VIEWABLE, but its transport row
   *  is gated: it is never exported as the latest version). */
  stale?: boolean
  /** Re-acquire through the pipeline (the Retry affordance). */
  onRetry: () => void
}

/** The transport state of one in-flight footer action. */
type TransportState = { action: 'save' | 'share' | 'print'; message: string } | null

export function ArtifactPreviewSheet({
  visible,
  onClose,
  title,
  bytes,
  mime,
  status,
  error,
  stale = false,
  onRetry,
}: ArtifactPreviewSheetProps) {
  const insets = useSafeAreaInsets()
  const [fileUri, setFileUri] = useState<string | null>(null)
  const [viewerError, setViewerError] = useState<string | null>(null)
  const [page, setPage] = useState<{ current: number; total: number } | null>(null)
  const [transport, setTransport] = useState<TransportState>(null)
  const writeRunRef = useRef(0)
  /** Bumped by the viewer's own Retry — a failed delivery write re-runs
   *  even when the acquired bytes are identical (a cached artifact the
   *  pipeline re-served unchanged would otherwise leave the viewer
   *  permanently unable to retry). */
  const [writeAttempt, setWriteAttempt] = useState(0)

  const isPdf = mime === 'application/pdf'

  // Write the EXACT acquired bytes into the delivery store once per
  // (visible, bytes, attempt) — the renderer and every transport consume
  // this same file, so the displayed document and the saved/shared/printed
  // document are byte-identical. The Retry bumps `writeAttempt` so a
  // write-side failure is always retryable (never a dead viewer).
  useEffect(() => {
    if (!visible || bytes == null) {
      setFileUri(null)
      setViewerError(null)
      setPage(null)
      return
    }
    setViewerError(null)
    const runId = ++writeRunRef.current
    writeDeliveryFile(bytes, deliveryFilename(title, mime))
      .then((file) => {
        if (runId !== writeRunRef.current) return
        setFileUri(file.uri)
      })
      .catch((cause: unknown) => {
        if (runId !== writeRunRef.current) return
        setViewerError(
          cause instanceof Error && cause.message
            ? cause.message
            : 'The document could not be opened.',
        )
      })
  }, [visible, bytes, title, mime, writeAttempt])

  // Reset the transport state when the surface closes.
  useEffect(() => {
    if (!visible) setTransport(null)
  }, [visible])

  const runTransport = async (
    action: 'save' | 'share' | 'print',
    run: () => Promise<void>,
  ) => {
    if (transport != null || bytes == null) return
    setTransport({ action, message: '' })
    try {
      await run()
      setTransport(null)
    } catch (cause: unknown) {
      setTransport({
        action,
        message:
          cause instanceof Error && cause.message ? cause.message : 'The action failed.',
      })
    }
  }

  const handleSave = () => {
    if (bytes == null) return
    runTransport('save', () => saveInvoiceArtifactPdf(bytes, deliveryFilename(title, mime)))
  }
  const handleShare = () => {
    if (bytes == null) return
    runTransport('share', () => shareInvoiceArtifactPdf(bytes, deliveryFilename(title, mime)))
  }
  const handlePrint = () => {
    if (bytes == null) return
    runTransport('print', () => printInvoiceArtifactPdf(bytes, deliveryFilename(title, mime)))
  }

  /** The viewer-side Retry: re-run BOTH the delivery write (bumping the
   *  attempt) and the artifact acquisition — a failure on either side is
   *  always retryable, never a permanently stuck error surface. */
  const retryViewer = () => {
    setWriteAttempt((a) => a + 1)
    onRetry()
  }

  return (
    <Modal
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent={false}
      visible={visible}
      onRequestClose={onClose}
      accessibilityViewIsModal
    >
      <View style={styles.screen}>
        {/* The document header: back navigation, the document title and
            identifier, the readable page indicator. */}
        <View style={[styles.header, { paddingTop: Math.max(insets.top, SPACE.xs) }]}>
          <Pressable
            accessibilityLabel="Close preview"
            accessibilityRole="button"
            onPress={onClose}
            hitSlop={SPACE.sm}
            style={styles.backButton}
          >
            <ChevronLeft size={24} color={TEXT_PRIMARY} />
          </Pressable>
          <View style={styles.headerTitles}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.headerTitle}>
              {title}
            </Text>
            <Text numberOfLines={1} style={styles.headerSubtitle}>
              {page != null ? `Page ${page.current} of ${page.total}` : isPdf ? 'PDF document' : 'Image document'}
            </Text>
          </View>
          <View style={styles.headerTrailing} />
        </View>

        {/* The full-viewport rendering area. */}
        <View style={styles.viewport}>
          {status === 'error' && error != null ? (
            <View style={styles.stateCard}>
              <FileText size={28} color={TEXT_DISABLED} />
              <Text style={styles.stateHeading}>The document could not be opened.</Text>
              <Text style={styles.stateBody}>{error}</Text>
              <Button title="Retry" variant="outline" onPress={retryViewer} />
            </View>
          ) : viewerError != null ? (
            <View style={styles.stateCard}>
              <FileText size={28} color={TEXT_DISABLED} />
              <Text style={styles.stateHeading}>The document could not be rendered.</Text>
              <Text style={styles.stateBody}>{viewerError}</Text>
              <Button title="Retry" variant="outline" onPress={retryViewer} />
            </View>
          ) : fileUri == null ? (
            <View style={styles.loadingCard}>
              <ActivityIndicator size="large" color={TEXT_SECONDARY} />
              <Text style={styles.stateBody}>Loading the document…</Text>
            </View>
          ) : isPdf ? (
            <Pdf
              key={`${fileUri}:${title}`}
              source={{ uri: fileUri }}
              style={styles.pdf}
              fitPolicy={0}
              minScale={1}
              maxScale={4}
              spacing={SPACE.sm}
              enableAntialiasing
              onLoadComplete={(numberOfPages) =>
                setPage((prev) =>
                  prev == null ? { current: 1, total: numberOfPages } : { ...prev, total: numberOfPages },
                )
              }
              onPageChanged={(current, total) => setPage({ current, total })}
              onError={(cause) =>
                setViewerError(
                  cause instanceof Error && cause.message
                    ? cause.message
                    : 'The PDF could not be rendered.',
                )
              }
            />
          ) : (
            <RNImage
              source={{ uri: fileUri }}
              style={styles.image}
              resizeMode="contain"
              accessible
              accessibilityLabel={`Preview of ${title}`}
            />
          )}
        </View>

        {/* The compact action row — Save / Share / Print operate on the
            exact bytes the viewer displays, without consuming the viewing
            area. Print is a PDF transport (an image is never printed as a
            PDF). A stale (superseded-version) artifact is never exported
            as the latest version (§9.5) — the row is gated with the
            truthful note. */}
        <View style={[styles.actions, { paddingBottom: Math.max(insets.bottom, SPACE.xs) }]}>
          {stale && bytes != null ? (
            <Text accessibilityRole="alert" style={styles.staleNote}>
              The displayed document is not the latest version — Save, Share and Print stay unavailable until the current version loads.
            </Text>
          ) : null}
          {transport != null && transport.message ? (
            <Text accessibilityRole="alert" numberOfLines={2} style={styles.transportError}>
              {transport.message}
            </Text>
          ) : null}
          <View style={styles.actionRow}>
            <View style={styles.actionCell}>
              <Button
                title="Save"
                variant="outline"
                onPress={handleSave}
                loading={transport?.action === 'save' && !transport.message}
                disabled={bytes == null || stale || (transport != null && transport.action !== 'save')}
                fullWidth
                accessibilityHint="Opens the Android save dialog for the document"
              />
            </View>
            <View style={styles.actionCell}>
              <Button
                title="Share"
                variant="outline"
                onPress={handleShare}
                loading={transport?.action === 'share' && !transport.message}
                disabled={bytes == null || stale || (transport != null && transport.action !== 'share')}
                fullWidth
                accessibilityHint="Opens the Android share panel with the document file"
              />
            </View>
            {isPdf ? (
              <View style={styles.actionCell}>
                <Button
                  title="Print"
                  variant="outline"
                  onPress={handlePrint}
                  loading={transport?.action === 'print' && !transport.message}
                  disabled={bytes == null || stale || (transport != null && transport.action !== 'print')}
                  fullWidth
                  accessibilityHint="Opens the Android print interface for the PDF"
                />
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  )
}

/** The transport filename of the artifact: the canonical title itself,
 *  PDF-suffixed for PDFs (the bill-number filename) and otherwise the
 *  document's own original filename (an image's real extension). */
function deliveryFilename(title: string, mime: string): string {
  if (mime === 'application/pdf') {
    return title.toLowerCase().endsWith('.pdf') ? title : `${title}.pdf`
  }
  return title
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    paddingHorizontal: SPACE.sm,
    paddingBottom: SPACE.sm,
    backgroundColor: SURFACE_CARD,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitles: {
    flex: 1,
    alignItems: 'center',
    gap: 0,
  },
  headerTitle: {
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    textAlign: 'center',
  },
  headerSubtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  headerTrailing: {
    width: 44,
  },
  viewport: {
    flex: 1,
  },
  pdf: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  image: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  stateCard: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.md,
    padding: SPACE.xl,
  },
  loadingCard: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.md,
  },
  stateHeading: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    textAlign: 'center',
  },
  stateBody: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    maxWidth: 280,
  },
  actions: {
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.sm,
    backgroundColor: SURFACE_CARD,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    gap: SPACE.xs,
  },
  actionRow: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  actionCell: {
    flex: 1,
  },
  transportError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  staleNote: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
})
