// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * LoadingIndicator — the mobile UI kit's loading surface over RN's
 * ActivityIndicator: the restrained spinner in the primary color, either
 * inline or centered on the surface that is resolving.
 */
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'

import { FONT, INDIGO, SURFACE_BACKGROUND, TEXT_SECONDARY } from '@/theme/tokens'

export interface LoadingIndicatorProps {
  /** Centers the indicator in the surrounding flex container. */
  center?: boolean
  /** Optional label announced (and shown) while loading. */
  label?: string
  /** Fills the whole screen (a surface-level resolution state). */
  fullscreen?: boolean
}

export function LoadingIndicator({ center = false, label, fullscreen = false }: LoadingIndicatorProps) {
  const content = (
    <View style={[styles.row, center && styles.centered]} accessibilityRole="progressbar">
      <ActivityIndicator color={INDIGO} size="small" />
      {label != null && label.length > 0 ? (
        <Text style={styles.label}>{label}</Text>
      ) : null}
    </View>
  )
  if (!fullscreen) return content
  return <View style={styles.fullscreen}>{content}</View>
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 8,
  },
  centered: {
    justifyContent: 'center',
  },
  label: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  fullscreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SURFACE_BACKGROUND,
  },
})
