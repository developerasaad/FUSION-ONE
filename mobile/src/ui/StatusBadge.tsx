// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * StatusBadge — the mobile UI kit's compact status pill (the same tones as
 * the web primitive: ok / warn / bad / neutral), for the summary surfaces
 * that show configuration or financial state at a glance. The tints are
 * DERIVED from the design tokens (token hex + alpha) — no color enters the
 * product outside theme/tokens.ts.
 */
import type { ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import { BORDER, DANGER, FONT, SUCCESS, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { withAlpha } from './color'

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'neutral'

export interface StatusBadgeProps {
  tone?: BadgeTone
  children: ReactNode
}

const TONE_STYLE: Record<BadgeTone, { background: string; foreground: string; border: string }> = {
  ok: { background: withAlpha(SUCCESS, 0.1), foreground: SUCCESS, border: withAlpha(SUCCESS, 0.2) },
  warn: { background: withAlpha(WARNING, 0.1), foreground: WARNING, border: withAlpha(WARNING, 0.2) },
  bad: { background: withAlpha(DANGER, 0.1), foreground: DANGER, border: withAlpha(DANGER, 0.2) },
  neutral: { background: withAlpha(TEXT_SECONDARY, 0.08), foreground: TEXT_SECONDARY, border: BORDER },
}

export function StatusBadge({ tone = 'neutral', children }: StatusBadgeProps) {
  const s = TONE_STYLE[tone]
  return (
    <View
      accessibilityRole="text"
      accessibilityLabel={typeof children === 'string' ? children : undefined}
      style={[styles.badge, { backgroundColor: s.background, borderColor: s.border }]}
    >
      <Text style={[styles.text, { color: s.foreground }]} numberOfLines={1}>
        {children}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  badge: {
    borderRadius: 999,
    borderWidth: 1,
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  text: {
    fontSize: FONT.caption,
    fontWeight: '600',
  },
})
