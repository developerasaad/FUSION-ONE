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
  /** The acquired artifact's exact bytes (null while loading / on error).
   *  The web sheet constructs the browser Blob it embeds from these bytes
   *  at its own platform boundary. */
  bytes: Uint8Array | null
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

/** The platform document embed: mounts the artifact's blob-URL viewer
 * (an iframe for PDFs, an img for images) inside a host View whose OWN
 * mount commit has attached its ref before the effect runs — the
 * mount-timing contract the sheet-level effect could not guarantee. */
function DocumentEmbed({ bytes, mime, title }: { bytes: Uint8Array; mime: string; title: string }) {
  const hostRef = useRef<ComponentRef<typeof View> | null>(null)
  useEffect(() => {
    const host = hostRef.current as unknown as HTMLDivElement | null
    if (host == null) return
    // The browser's embed needs an object URL — the Blob is constructed at
    // this platform boundary from the pipeline's byte-exact Uint8Array.
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }))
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
  }, [bytes, mime, title])
  return <View ref={hostRef} style={styles.embedHost} />
}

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
  // The document viewer: the DocumentEmbed component below mounts the
  // platform embed (the artifact's blob URL in an iframe / img) — its own
  // effect runs on ITS mount commit, after its host ref has attached (the
  // sheet's effect raced the Modal's child mount on the web target: the
  // ref read at the sheet's effect time was still null and the embed never
  // appeared).

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
        {title}
      </Text>

      {stale && status === 'ready' && bytes != null ? (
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
        ) : status === 'loading' || bytes == null ? (
          <View style={styles.messageBlock}>
            <Text accessibilityRole="progressbar" style={styles.messageBody}>
              Opening document…
            </Text>
          </View>
        ) : (
          // The platform embed — the artifact's own blob-URL viewer (the
          // Blob is constructed at this platform boundary from the
          // pipeline's byte-exact Uint8Array).
          <DocumentEmbed bytes={bytes} mime={mime} title={title} />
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
