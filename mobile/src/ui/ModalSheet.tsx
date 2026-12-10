// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ModalSheet — the mobile UI kit's bottom-sheet modal frame (the sheet
 * scaffold the CreateSheet established, lifted into the kit as the shared
 * primitive of the business sheets: the pickers of the sale editor, the
 * record-payment sheet, the next-batch notice).
 *
 * A React Native Modal with the slide animation, the token-derived scrim
 * backdrop that dismisses on press, and a white sheet surface with rounded
 * top corners + the safe-area bottom padding. NO external library — the
 * same primitives the CreateSheet composes. The consumer renders the
 * sheet's content (title, body, actions) inside.
 */
import type { ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { BORDER, RADIUS, SPACE, SURFACE_CARD, TEXT_PRIMARY } from '@/theme/tokens'
import { withAlpha } from './color'

export interface ModalSheetProps {
  visible: boolean
  onClose: () => void
  children: ReactNode
}

export function ModalSheet({ visible, onClose, children }: ModalSheetProps) {
  const insets = useSafeAreaInsets()
  return (
    <Modal
      animationType="slide"
      transparent
      visible={visible}
      onRequestClose={onClose}
      accessibilityViewIsModal
    >
      <View style={styles.backdrop}>
        {/* The scrim: press anywhere outside the sheet to dismiss. */}
        <Pressable
          accessibilityLabel="Close"
          accessibilityRole="button"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <View style={[styles.sheet, { paddingBottom: insets.bottom > 0 ? insets.bottom : SPACE.lg }]}>
          {children}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    // The token-derived scrim (TEXT_PRIMARY at 40% — the same scrim the
    // CreateSheet renders).
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.4),
  },
  sheet: {
    backgroundColor: SURFACE_CARD,
    borderTopLeftRadius: RADIUS.lg,
    borderTopRightRadius: RADIUS.lg,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: BORDER,
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.lg,
    gap: SPACE.md,
    maxHeight: '85%',
  },
})
