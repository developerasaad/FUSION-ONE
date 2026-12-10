// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MoneyText — the mobile UI kit's ONE money display control.
 *
 * The FORMATTING is the shared core's formatMoney (en-IN, two decimals,
 * sign preserved, the em-dash for a missing amount) — the exact function
 * the web target renders with. The mobile design language (unified
 * application §35) prefixes the formatted number with the ₹ currency
 * symbol; a missing amount renders the em-dash WITHOUT a currency prefix
 * (no amount → no currency).
 *
 * The decimals render dimmed like the web's Amount control: the integer
 * part carries the weight, the decimals stay readable but quiet, and
 * tabular figures prevent reflow when a value changes.
 */
import { StyleSheet, Text, View } from 'react-native'

import { formatMoney } from '@fusion-one/core'
import { DANGER, FONT, SUCCESS, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'

/** The display tone — the financial-status colors of the design tokens. */
export type MoneyTone = 'default' | 'success' | 'danger' | 'muted'
export type MoneySize = 'sm' | 'md' | 'lg'

export interface MoneyTextProps {
  value: number | string | null | undefined
  tone?: MoneyTone
  size?: MoneySize
}

const MISSING = '—'

/** Split a formatted amount into the whole part and the decimals. */
function splitFormatted(formatted: string): { whole: string; decimals: string | null } {
  const dotIdx = formatted.lastIndexOf('.')
  if (dotIdx === -1) return { whole: formatted, decimals: null }
  return { whole: formatted.slice(0, dotIdx), decimals: formatted.slice(dotIdx + 1) }
}

export function MoneyText({ value, tone = 'default', size = 'md' }: MoneyTextProps) {
  const formatted = formatMoney(value)
  const missing = formatted === MISSING
  const { whole, decimals } = splitFormatted(formatted)

  const toneColor = {
    default: TEXT_PRIMARY,
    success: SUCCESS,
    danger: DANGER,
    muted: TEXT_SECONDARY,
  }[tone]

  const scale = {
    sm: { whole: FONT.body, dec: FONT.caption },
    md: { whole: FONT.bodyLarge, dec: FONT.caption },
    lg: { whole: FONT.heading, dec: FONT.body },
  }[size]

  return (
    <View
      style={styles.row}
      accessibilityLabel={missing ? MISSING : `${formatted} rupees`}
    >
      <Text style={[styles.whole, { fontSize: scale.whole, color: toneColor }]} numberOfLines={1}>
        {missing ? MISSING : `₹${whole}`}
        {!missing && decimals != null && (
          <Text style={[styles.decimals, { fontSize: scale.dec }]}>.{decimals}</Text>
        )}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'baseline',
  },
  whole: {
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  decimals: {
    color: TEXT_SECONDARY,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
  },
})
