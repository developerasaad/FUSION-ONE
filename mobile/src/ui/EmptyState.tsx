// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * EmptyState — the mobile UI kit's honest empty/absent surface: a quiet
 * icon, a title and an explanation, with an optional action control. This
 * is the surface the batch placeholders render — it never fabricates data
 * or functionality; the copy states plainly what opens later.
 */
import type { ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'

import { FONT, SPACE, TEXT_DISABLED, TEXT_SECONDARY } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'

export interface EmptyStateProps {
  title: string
  description?: string
  /** A leading icon; defaults to none (each surface picks its own glyph). */
  icon?: LucideIcon
  /** Optional action control (a Button or link row). */
  action?: ReactNode
}

export function EmptyState({ title, description, icon: Icon, action }: EmptyStateProps) {
  return (
    <View style={styles.container}>
      {Icon != null ? (
        <View style={styles.iconWrap}>
          <Icon size={ICON_SIZE.lg} color={TEXT_DISABLED} />
        </View>
      ) : null}
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {description != null && description.length > 0 ? (
        <Text style={styles.description}>{description}</Text>
      ) : null}
      {action != null ? <View style={styles.actionWrap}>{action}</View> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACE.xl,
    gap: SPACE.md,
  },
  iconWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACE.xs,
  },
  title: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    textAlign: 'center',
  },
  description: {
    fontSize: FONT.body,
    textAlign: 'center',
  },
  actionWrap: {
    marginTop: SPACE.md,
  },
})
