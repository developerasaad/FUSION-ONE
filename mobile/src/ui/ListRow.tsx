// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ListRow — the mobile UI kit's list row: a leading icon, a title, an
 * optional secondary description, and a trailing chevron for the rows that
 * navigate. One control serves the grouped navigation lists (the More
 * workspace) and every future settings/menu surface, with a destructive
 * tone for the sign-out row. The row keeps the 44dp minimum target, a
 * restrained pressed state, and an accessibility label.
 */
import { useState } from 'react'
import { ChevronRight } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'

import {
  BORDER,
  DANGER,
  FONT,
  RADIUS,
  SPACE,
  SURFACE_BACKGROUND,
  SURFACE_CARD,
  TEXT_DISABLED,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
  TOUCH_TARGET_MIN,
} from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'

export interface ListRowProps {
  title: string
  description?: string
  icon?: LucideIcon
  /** The press behavior; omit for a non-interactive informational row. */
  onPress?: () => void
  /** The destructive tone (sign out). */
  danger?: boolean
  /** Hides the trailing chevron (non-navigating action rows). */
  hideChevron?: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
  disabled?: boolean
}

export function ListRow({
  title,
  description,
  icon: Icon,
  onPress,
  danger = false,
  hideChevron = false,
  accessibilityLabel,
  accessibilityHint,
  disabled = false,
}: ListRowProps) {
  const [pressed, setPressed] = useState(false)
  const titleColor = disabled ? TEXT_DISABLED : danger ? DANGER : TEXT_PRIMARY
  const interactive = onPress != null && !disabled

  const row = (
    <View style={[styles.rowContent, { opacity: disabled ? 0.6 : 1 }]}>
      {Icon != null ? (
        <View style={styles.iconWrap}>
          <Icon size={ICON_SIZE.md} color={danger ? DANGER : TEXT_SECONDARY} />
        </View>
      ) : null}
      <View style={styles.textBlock}>
        <Text style={[styles.title, { color: titleColor }]} numberOfLines={1}>
          {title}
        </Text>
        {description != null && description.length > 0 ? (
          <Text style={styles.description} numberOfLines={2}>
            {description}
          </Text>
        ) : null}
      </View>
      {!hideChevron ? (
        <View style={styles.chevronWrap}>
          <ChevronRight size={ICON_SIZE.sm} color={TEXT_DISABLED} />
        </View>
      ) : null}
    </View>
  )

  if (!interactive) {
    return <View style={styles.base}>{row}</View>
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      disabled={disabled}
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      style={[styles.base, pressed && styles.pressed]}
    >
      {row}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  base: {
    minHeight: TOUCH_TARGET_MIN + 4,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm + 2,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
  },
  pressed: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  rowContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  iconWrap: {
    width: ICON_SIZE.md + 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textBlock: {
    flexShrink: 1,
    gap: 2,
  },
  title: {
    fontSize: FONT.body,
    fontWeight: '500',
  },
  description: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  chevronWrap: {
    flexShrink: 0,
  },
})
