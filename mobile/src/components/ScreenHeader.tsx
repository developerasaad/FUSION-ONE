// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ScreenHeader — the minimal header of the shell's pushed surfaces (the
 * More workspace placeholders of this batch and the focused editors of the
 * next batches): a back control, the surface title, and the safe-area top
 * inset — full-bleed, no shell chrome (see the shell-visibility contract in
 * components/shell.ts).
 */
import { ChevronLeft } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { HEADER_ROW_HEIGHT, ICON_SIZE } from '@/theme/layout'
import { FONT, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY, TOUCH_TARGET_MIN } from '@/theme/tokens'

export interface ScreenHeaderProps {
  title: string
  /** Where Back goes when there is no history (a deep-linked surface). */
  fallbackHref: string
  /** Overrides the back behavior (the editors' unsaved-change intercept). */
  onBack?: () => void
}

export function ScreenHeader({ title, fallbackHref, onBack }: ScreenHeaderProps) {
  const insets = useSafeAreaInsets()
  const router = useRouter()

  const goBack = () => {
    if (onBack != null) {
      onBack()
      return
    }
    if (router.canGoBack()) router.back()
    else router.navigate(fallbackHref)
  }

  return (
    <View style={[styles.frame, { paddingTop: insets.top }]}>
      <View style={styles.row}>
        <Pressable
          accessibilityLabel="Back"
          accessibilityRole="button"
          hitSlop={SPACE.xs}
          onPress={goBack}
          style={styles.backButton}
        >
          <ChevronLeft size={ICON_SIZE.md} color={TEXT_PRIMARY} />
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    alignSelf: 'stretch',
    backgroundColor: SURFACE_BACKGROUND,
  },
  row: {
    height: HEADER_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    paddingHorizontal: SPACE.sm,
  },
  backButton: {
    width: TOUCH_TARGET_MIN,
    height: TOUCH_TARGET_MIN,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flexShrink: 1,
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
})
