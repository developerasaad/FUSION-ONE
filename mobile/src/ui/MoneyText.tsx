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
 *
 * RESPONSIVE FINANCIAL TYPOGRAPHY (§8.1 — the correction): a financial
 * amount must remain READABLE and COMPLETE — important digits are never
 * silently truncated by an ellipsis while usable space exists. The
 * control measures its available width (the row stretches to its parent's
 * allocation) and applies a BOUNDED font-size adjustment (a smooth scale
 * down to MIN_SCALE) so the full formatted amount fits the slot; the
 * baseline alignment and the tabular numerals stay stable (both parts
 * scale by the same factor). An extreme amount that cannot fit even at
 * the bound adapts the parent's layout — the single-line clip is the
 * last resort, never the first choice.
 */
import { useEffect, useRef, useState } from 'react'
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

/** The bounded adjustment floor (§8.1): below this the parent layout must
 *  adapt — clipping a readable size further is not accommodation. */
const MIN_SCALE = 0.72
/** The estimated advance width of one tabular digit at the whole part's
 *  font size (tabular numerals ≈ 0.6em; the ₹ and separators average in). */
const GLYPH_WIDTH_EM = 0.64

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

  // The measured available width — latched MONOTONICALLY (only a genuinely
  // larger slot — rotation, a relayout — raises it). A content-sized row
  // never adjusts (its width IS the text's need at the base scale); a
  // constrained row reports the parent's allocation and the bounded
  // adjustment engages. The monotonic latch keeps the loop stable for
  // partially-constrained parents (a post-scaling content width never
  // masquerades as the available slot).
  const [availableWidth, setAvailableWidth] = useState<number | null>(null)
  const widthRef = useRef<number | null>(null)
  useEffect(() => {
    widthRef.current = null
    setAvailableWidth(null)
  }, [formatted])
  const onRowLayout = (width: number): void => {
    if (widthRef.current == null || width > widthRef.current) {
      widthRef.current = width
      setAvailableWidth(width)
    }
  }

  // The §8.1 bounded adjustment: estimate the rendered width at the base
  // scale (tabular glyph metrics) and scale BOTH parts by the same factor
  // so the complete amount fits the measured slot — never an ellipsis
  // while the bound can still deliver a readable size.
  const glyphCount = missing
    ? 1
    : whole.length + 1 + (decimals != null ? decimals.length + 1 : 0)
  const estimatedWidth = glyphCount * GLYPH_WIDTH_EM * scale.whole
  const fontScale =
    availableWidth == null || estimatedWidth <= availableWidth
      ? 1
      : Math.max(MIN_SCALE, Math.min(1, availableWidth / estimatedWidth))
  const wholeSize = Math.round(scale.whole * fontScale)
  const decSize = Math.max(FONT.caption, Math.round(scale.dec * fontScale))

  return (
    <View
      style={styles.row}
      onLayout={(e) => onRowLayout(e.nativeEvent.layout.width)}
      accessibilityLabel={missing ? MISSING : `${formatted} rupees`}
    >
      <Text style={[styles.whole, { fontSize: wholeSize, color: toneColor }]} numberOfLines={1}>
        {missing ? MISSING : `₹${whole}`}
        {!missing && decimals != null && (
          <Text style={[styles.decimals, { fontSize: decSize }]}>.{decimals}</Text>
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
