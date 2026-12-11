// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * preview — the PDF preview surface of the mobile application (EXPO WEB
 * VARIANT).
 *
 * The preview contract (mandate §68–§72): the preview shows the SAME
 * backend-generated canonical artifact the other actions operate on —
 * never a client regeneration, never a screenshot. On the Expo web
 * verification target the browser IS the platform renderer: the artifact's
 * blob URL is embedded in a DOCUMENT VIEWER surface — an <iframe> for PDFs
 * (the browser's own embedded PDF viewer), the platform image element for
 * image documents — inside the application's bottom-sheet frame. This is a
 * document viewer, NOT the application's interface: no WebView wraps the
 * app itself, and the embed exists only while the preview sheet is open.
 *
 * The embed node is created through the DOM (document.createElement) and
 * mounted under a ref'd View — react-native-web renders View as a real DOM
 * node, so the document viewer is an ordinary child of the sheet. The
 * blob URL is created when the artifact arrives and revoked on
 * cleanup/unmount.
 *
 * The native variant (preview.tsx) keeps the same interface with its
 * honest capability notice (react-native-pdf / expo-pdf + expo-file-system
 * + expo-sharing are the next-build requirements).
 */
import { useEffect, useRef, type ComponentRef } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import { RefreshCw } from 'lucide-react-native'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { ModalSheet } from '@/ui/ModalSheet'

/** True on the web target — the browser's embedded viewers render the artifact. */
export const DOCUMENT_PREVIEW_AVAILABLE = true

export interface ArtifactPreviewSheetProps {
  visible: boolean
  onClose: () => void
  /** The artifact's display title (the canonical filename). */
  title: string
  /** The acquired artifact (null while loading / on error). */
  blob: Blob | null
  /** The artifact's MIME type ('application/pdf' or an image type). */
  mime: string
  /** 'loading' while the artifact is being acquired. */
  status: 'loading' | 'ready' | 'error'
  /** The acquisition failure message (rendered when status is 'error'). */
  error: string | null
  /** True when the artifact in hand is NOT the current document version
   *  (§9.5) — stated truthfully above the viewer (the web sheet carries
   *  no transport row; the section's actions are the export gates). */
  stale?: boolean
  /** Re-acquire through the pipeline (the Retry affordance). */
  onRetry: () => void
}

/** The embed viewport's fixed height — the sheet is bounded (85% max), so a
 *  fixed document area keeps the viewer's geometry stable across the
 *  loading → ready transition (no layout shift when the embed mounts). */
const EMBED_HEIGHT = 460

export function ArtifactPreviewSheet({
  visible,
  onClose,
  title,
  blob,
  mime,
  status,
  error,
  stale = false,
  onRetry,
}: ArtifactPreviewSheetProps) {
  const embedHostRef = useRef<ComponentRef<typeof View> | null>(null)

  // The document viewer: create the artifact's blob URL and mount the
  // platform embed under the host View — recreated when the artifact
  // changes, removed + revoked on cleanup.
  useEffect(() => {
    if (!visible || status !== 'ready' || blob == null) return
    const host = embedHostRef.current as unknown as HTMLDivElement | null
    if (host == null) return

    const url = URL.createObjectURL(blob)
    let embed: HTMLIFrameElement | HTMLImageElement
    if (mime === 'application/pdf') {
      const frame = document.createElement('iframe')
      frame.src = url
      frame.style.width = '100%'
      frame.style.height = '100%'
      frame.style.border = '0'
      frame.title = title
      embed = frame
    } else {
      const image = document.createElement('img')
      image.src = url
      image.alt = title
      image.style.width = '100%'
      image.style.height = '100%'
      image.style.objectFit = 'contain'
      embed = image
    }
    host.appendChild(embed)
    return () => {
      embed.remove()
      URL.revokeObjectURL(url)
    }
  }, [visible, status, blob, mime, title])

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
        {title}
      </Text>

      {stale && status === 'ready' && blob != null ? (
        <Text accessibilityRole="alert" style={styles.staleNote}>
          The displayed document is not the latest version — the document actions stay unavailable until the current version loads.
        </Text>
      ) : null}

      <View style={styles.embedViewport}>
        {status === 'error' ? (
          <View style={styles.messageBlock}>
            <Text style={styles.messageHeading}>The document could not be opened.</Text>
            {error != null ? <Text style={styles.messageBody}>{error}</Text> : null}
            <Button
              title="Try Again"
              variant="outline"
              icon={RefreshCw}
              onPress={onRetry}
            />
          </View>
        ) : status === 'loading' || blob == null ? (
          <View style={styles.messageBlock}>
            <Text accessibilityRole="progressbar" style={styles.messageBody}>
              Opening document…
            </Text>
          </View>
        ) : (
          // The ref'd host — the platform embed mounts under this View on
          // the web target (react-native-web renders it as the DOM node).
          <View ref={embedHostRef} style={styles.embedHost} />
        )}
      </View>

      <Button title="Close" variant="outline" onPress={onClose} fullWidth />
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  embedViewport: {
    height: EMBED_HEIGHT,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: SURFACE_BACKGROUND,
    overflow: 'hidden',
  },
  embedHost: {
    flex: 1,
  },
  messageBlock: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    padding: SPACE.lg,
  },
  messageHeading: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: DANGER,
    textAlign: 'center',
  },
  messageBody: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  staleNote: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
})
