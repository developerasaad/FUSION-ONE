// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * preview — the PDF preview surface of the mobile application (NATIVE
 * VARIANT).
 *
 * The preview contract (mandate §68–§72): the preview shows the SAME
 * backend-generated canonical artifact the other actions operate on —
 * never a client regeneration, never a screenshot. On native that needs a
 * real PDF RENDERER (react-native-pdf or the expo-pdf module renders pages
 * onto native views) plus, to hand the artifact to the device's own PDF
 * application, the file adapter (expo-file-system writes the app-private
 * file; expo-sharing opens the external-app sheet). NONE of these modules
 * is in this build's dependency set, and NO new dependency may join this
 * batch — so this variant HONESTLY states the limit instead of faking a
 * preview. The document surfaces gate the Preview affordance on
 * DOCUMENT_PREVIEW_AVAILABLE and render the same notice inline; this
 * component is the defensive in-app presentation if one is ever opened.
 *
 * THE NEXT-BUILD REQUIREMENT: add react-native-pdf (or expo-pdf) +
 * expo-file-system + expo-sharing and replace exactly this file
 * (preview.web.tsx keeps the same interface with the REAL embed viewer for
 * the Expo web verification target).
 */
import { StyleSheet, Text, View } from 'react-native'

import { FileText } from 'lucide-react-native'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_DISABLED, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { ModalSheet } from '@/ui/ModalSheet'

/** False on native — the surfaces render the honest capability note. */
export const DOCUMENT_PREVIEW_AVAILABLE = false

export interface ArtifactPreviewSheetProps {
  visible: boolean
  onClose: () => void
  /** The artifact's display title (the canonical filename). */
  title: string
  /** The acquired artifact. Unused on native — the capability note renders. */
  blob: Blob | null
  /** The artifact's MIME type ('application/pdf' or an image type). */
  mime: string
  /** 'loading' while the artifact is being acquired. */
  status: 'loading' | 'ready' | 'error'
  /** The acquisition failure message (rendered when status is 'error'). */
  error: string | null
  /** Re-acquire through the pipeline (the Retry affordance). */
  onRetry: () => void
}

/**
 * The native preview surface — the HONEST capability notice, never a fake
 * preview: PDF pages cannot be rendered in-app this build (no PDF renderer
 * module), and the artifact cannot be handed to the device PDF application
 * (no file module). Everything works in the web preview.
 */
export function ArtifactPreviewSheet({ visible, onClose, title, status, error }: ArtifactPreviewSheetProps) {
  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      <View style={styles.noticeCard}>
        <FileText size={24} color={TEXT_DISABLED} />
        {status === 'error' && error != null ? (
          <>
            <Text style={styles.noticeHeading}>The document could not be opened.</Text>
            <Text style={styles.noticeBody}>{error}</Text>
          </>
        ) : (
          <>
            <Text style={styles.noticeHeading}>PDF preview arrives with the native document batch</Text>
            <Text style={styles.noticeBody}>
              In-app PDF rendering needs a PDF renderer module, and opening the file with the
              device&apos;s PDF application needs the file adapter — both arrive with the next
              native build. Preview, save, share and print run fully in the web preview.
            </Text>
          </>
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
    color: TEXT_SECONDARY,
  },
  noticeCard: {
    alignItems: 'center',
    gap: SPACE.sm,
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.xl,
  },
  noticeHeading: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  noticeBody: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
})
