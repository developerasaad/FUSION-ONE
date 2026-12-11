// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Button — the mobile UI kit's ONE pressable action control.
 *
 * Three variants mirror the web kit: primary (the indigo primary action),
 * outline (the restrained outlined action) and destructive (the
 * financial-danger action). Pressed states stay in the design language:
 * the primary uses the INDIGO_PRESSED token; the other variants dim
 * slightly. Every control honors the 44dp minimum touch target (§76), and
 * every instance carries an accessibility label.
 *
 * LOADING KEEPS THE FOOTPRINT (the ownership contract): the button's
 * intrinsic dimensions are established by its icon-and-label structure,
 * and a loading state NEVER swaps that structure for a bare spinner —
 * the icon and label stay mounted (visually suppressed), preserving the
 * exact intrinsic width and height, while the spinner overlays the
 * content centered. The button's geometry is therefore identical before,
 * during and after the in-flight operation — no shrinking to a spinner,
 * no reflow of the surrounding layout when the action completes.
 */
import { useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'

import { BORDER, DANGER, INDIGO, INDIGO_PRESSED, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { SPACE, RADIUS, FONT } from '@/theme/tokens'
import { withAlpha } from './color'

export type ButtonVariant = 'primary' | 'outline' | 'destructive'

export interface ButtonProps {
  /** The visible title (also the default accessibility label). */
  title: string
  onPress: () => void
  variant?: ButtonVariant
  disabled?: boolean
  /** Swaps the content for a spinner (the label is kept for screen readers). */
  loading?: boolean
  fullWidth?: boolean
  /** Optional leading icon (Lucide, via react-native-svg). */
  icon?: LucideIcon
  /** Overrides the derived accessibility label (required for icon-only use). */
  accessibilityLabel?: string
  accessibilityHint?: string
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  fullWidth = false,
  icon: Icon,
  accessibilityLabel,
  accessibilityHint,
}: ButtonProps) {
  const [pressed, setPressed] = useState(false)
  const inactive = disabled || loading

  const palette = {
    primary: { background: INDIGO, pressedBackground: INDIGO_PRESSED, foreground: SURFACE_CARD, spinner: SURFACE_CARD },
    outline: {
      background: SURFACE_CARD,
      pressedBackground: withAlpha(TEXT_PRIMARY, 0.04),
      foreground: TEXT_PRIMARY,
      spinner: INDIGO,
    },
    destructive: {
      background: DANGER,
      pressedBackground: withAlpha(DANGER, 0.85),
      foreground: SURFACE_CARD,
      spinner: SURFACE_CARD,
    },
  }[variant]

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading || undefined }}
      disabled={inactive}
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      style={[
        styles.base,
        fullWidth && styles.fullWidth,
        { backgroundColor: pressed && !inactive ? palette.pressedBackground : palette.background },
        disabled && styles.disabledBackground,
        variant === 'outline' && !disabled && styles.outlineBorder,
      ]}
    >
      {/* The ONE permanent icon-and-label structure — the loading state
          suppresses its content visually WITHOUT unmounting it, so the
          button keeps its exact footprint (the icon slot and the label
          keep their measured widths; the spinner overlays the center). */}
      <View style={styles.contentRow}>
        {Icon != null ? (
          <View style={styles.iconSlot} pointerEvents="none" accessible={false} accessibilityElementsHidden={loading}>
            <Icon
              size={ICON}
              color={disabled ? TEXT_DISABLED : palette.foreground}
              style={loading ? styles.suppressed : undefined}
            />
          </View>
        ) : null}
        <Text
          style={[styles.title, { color: disabled ? TEXT_DISABLED : palette.foreground }, loading && styles.suppressed]}
          numberOfLines={1}
          accessible={false}
          accessibilityElementsHidden={loading}
        >
          {title}
        </Text>
        {loading ? (
          <View style={styles.spinnerOverlay} pointerEvents="none">
            <ActivityIndicator color={palette.spinner} size="small" />
          </View>
        ) : null}
      </View>
    </Pressable>
  )
}

const ICON = 18

const styles = StyleSheet.create({
  base: {
    minHeight: TOUCH_TARGET_MIN,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 1,
  },
  fullWidth: {
    alignSelf: 'stretch',
  },
  outlineBorder: {
    borderWidth: 1,
    borderColor: BORDER,
  },
  disabledBackground: {
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
  },
  contentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
  },
  iconSlot: {
    width: ICON,
    height: ICON,
    alignItems: 'center',
    justifyContent: 'center',
  },
  suppressed: {
    opacity: 0,
  },
  spinnerOverlay: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: FONT.body,
    fontWeight: '600',
  },
})
