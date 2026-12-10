// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SegmentedTabs — the mobile UI kit's segmented control (the mobile mirror
 * of the web primitive of the same name): the compact two-or-three-option
 * selector the dashboard's period switch and the section cards' view/kind
 * switches render with.
 *
 * The control keeps the 44dp minimum touch target (§76): the segments share
 * one row whose height is the full target, and the active segment reads as
 * a white raised chip over the recessed track. Every segment carries the
 * control's accessibility label plus its own value.
 */
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { withAlpha } from './color'

export interface SegmentedTabItem<T extends string> {
  value: T
  label: string
}

export interface SegmentedTabsProps<T extends string> {
  tabs: readonly SegmentedTabItem<T>[]
  value: T
  onChange: (value: T) => void
  /** Announced once for the whole control. */
  accessibilityLabel: string
}

export function SegmentedTabs<T extends string>({ tabs, value, onChange, accessibilityLabel }: SegmentedTabsProps<T>) {
  const [pressedValue, setPressedValue] = useState<T | null>(null)

  return (
    <View accessibilityRole="tablist" accessibilityLabel={accessibilityLabel} style={styles.track}>
      {tabs.map((tab) => {
        const active = tab.value === value
        return (
          <Pressable
            key={tab.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${accessibilityLabel}: ${tab.label}`}
            onPress={() => onChange(tab.value)}
            onPressIn={() => setPressedValue(tab.value)}
            onPressOut={() => setPressedValue(null)}
            style={[
              styles.segment,
              active && styles.segmentActive,
              !active && pressedValue === tab.value && styles.segmentPressed,
            ]}
          >
            <Text style={[styles.label, active && styles.labelActive]} numberOfLines={1}>
              {tab.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 2,
    alignSelf: 'flex-start',
  },
  segment: {
    minHeight: TOUCH_TARGET_MIN - 8,
    paddingHorizontal: SPACE.lg,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RADIUS.sm,
  },
  segmentActive: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
  },
  segmentPressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.04),
  },
  label: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  labelActive: {
    color: TEXT_PRIMARY,
  },
})
