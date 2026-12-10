// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SectionHeading — the mobile UI kit's in-page section heading, the same
 * quiet typographic treatment as the web primitive: a small semibold title
 * with an optional secondary description and an optional trailing action
 * (reserved for the screens that need one; the header comment of the web
 * primitive is the behavioral reference).
 */
import type { ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import { FONT, SPACE, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'

export interface SectionHeadingProps {
  title: string
  description?: string
  /** Optional trailing action (a small control on the right). */
  action?: ReactNode
}

export function SectionHeading({ title, description, action }: SectionHeadingProps) {
  return (
    <View style={styles.row}>
      <View style={styles.textBlock}>
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        {description != null && description.length > 0 ? (
          <Text style={styles.description}>{description}</Text>
        ) : null}
      </View>
      {action != null ? <View style={styles.actionBlock}>{action}</View> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  textBlock: {
    flexShrink: 1,
  },
  title: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  description: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    marginTop: SPACE.xs,
  },
  actionBlock: {
    flexShrink: 0,
  },
})
