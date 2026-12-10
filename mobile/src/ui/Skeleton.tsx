// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Skeleton — the mobile UI kit's placeholder box: the reserved-geometry
 * placeholder the dashboard's pending slots render (the mobile counterpart
 * of the web kit's Skeleton). A quiet recessed box sized by the consumer to
 * match the loaded slot's EXACT geometry, so a pending section never shifts
 * layout when its authoritative values arrive — the permanent-card
 * discipline (§47) expressed with native primitives. No fabricated values
 * ever render inside one.
 */
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { RADIUS, TEXT_PRIMARY } from '@/theme/tokens'
import { withAlpha } from './color'

export interface SkeletonProps {
  width?: number | `${number}%`
  height: number
  /** Extra style (alignment within the reserved slot). */
  style?: StyleProp<ViewStyle>
}

export function Skeleton({ width = '100%', height, style }: SkeletonProps) {
  return (
    <View
      accessibilityLabel="Loading"
      style={[styles.box, { width, height }, style]}
    />
  )
}

const styles = StyleSheet.create({
  box: {
    // The token-derived recessed tint (TEXT_PRIMARY at 6% — the same quiet
    // slate the pressed states use; no color outside tokens.ts).
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.06),
    borderRadius: RADIUS.sm,
  },
})
