// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Card — the mobile UI kit's white surface container (the same surface
 * language as the web application: white card on the slate page
 * background, restrained border, the medium radius from the design
 * tokens).
 */
import type { ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { BORDER, RADIUS, SPACE, SURFACE_CARD } from '@/theme/tokens'

export interface CardProps {
  children: ReactNode
  /** Extra style on the surface (margins, alignment; padding stays uniform). */
  style?: StyleProp<ViewStyle>
}

export function Card({ children, style }: CardProps) {
  return <View style={[styles.card, style]}>{children}</View>
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.xl,
  },
})
