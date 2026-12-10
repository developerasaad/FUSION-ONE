// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * CreateFab — the central Create control of the application shell (§38):
 * a circular 56dp indigo button with the white Lucide Plus glyph
 * (24dp), raised so its top edge protrudes 16dp ABOVE the bottom nav
 * bar's top edge — the sun-half-rising look. The shadow stays restrained
 * (§76) and the 56dp circle exceeds the 44dp minimum target by itself.
 *
 * The FAB is NOT a navigation destination: it opens the Create sheet
 * (CreateSheet), and the current tab's active state is untouched while the
 * sheet opens or closes. The (app) layout anchors it — centered
 * horizontally above the nav bar (see fabBottomOffset in theme/layout).
 */
import { Plus } from 'lucide-react-native'
import { useState } from 'react'
import { Pressable, StyleSheet } from 'react-native'

import { FAB_SIZE, ICON_SIZE } from '@/theme/layout'
import { INDIGO, INDIGO_PRESSED, SURFACE_CARD, TEXT_PRIMARY } from '@/theme/tokens'

export interface CreateFabProps {
  /** Opens the Create sheet. */
  onPress: () => void
}

export function CreateFab({ onPress }: CreateFabProps) {
  const [pressed, setPressed] = useState(false)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Create"
      accessibilityHint="Opens the create actions sheet"
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      style={[
        styles.fab,
        pressed && styles.fabPressed,
        { shadowColor: TEXT_PRIMARY },
      ]}
    >
      <Plus size={ICON_SIZE.lg} color={SURFACE_CARD} strokeWidth={2.5} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  fab: {
    width: FAB_SIZE,
    height: FAB_SIZE,
    borderRadius: FAB_SIZE / 2,
    backgroundColor: INDIGO,
    alignItems: 'center',
    justifyContent: 'center',
    // The restrained elevation shadow (§76): enough to lift the FAB off
    // the bar, never a glow. Android elevation; iOS the shadow-* set.
    elevation: 6,
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  fabPressed: {
    backgroundColor: INDIGO_PRESSED,
    elevation: 4,
    shadowOpacity: 0.18,
  },
})
