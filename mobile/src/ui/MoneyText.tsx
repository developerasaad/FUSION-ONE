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
 * control measures the slot its PARENT grants it and applies a BOUNDED
 * font-size adjustment (a smooth scale down to MIN_SCALE) so the full
 * formatted amount fits the slot; the baseline alignment and the tabular
 * numerals stay stable (both parts scale by the same factor). An extreme
 * amount that cannot fit even at the bound adapts the parent's layout —
 * the single-line clip is the last resort, never the first choice.
 *
 * AVAILABLE-WIDTH OWNERSHIP (the cycle-free contract): the slot width is
 * measured ONCE per parent geometry and never reset by a value change —
 * a layout width is only latched as the owned slot when it EXCEEDS the
 * current rendered content (the parent granted more room than the text
 * needs: the stretched rows of the card slots). A content-sized row never
 * latches its own content width as a slot, so its typography stays at the
 * base scale and the parent adapts. A new formatted value therefore
 * renders against the ALREADY-OWNED slot synchronously in the same
 * render pass — no per-value measurement reset, no post-layout
 * font-adjustment cycle, no flash between conflicting scales.
 */
import { useRef, useState } from 'react'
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
/** The estimate error margin of the ownership rule — a layout width must
 *  exceed the rendered content by this margin before it is latched as the
 *  parent-granted slot (the estimate is a glyph-metric approximation, not
 *  a text measurement). */
const SLOT_MARGIN = 1.15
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

/** The estimated rendered width at the CURRENT scale — the content the
 * row would occupy right now (the estimate the ownership rule compares
 * the measured layout width against). */
function estimatedContentWidth(
  glyphCount: number,
  wholeFont: number,
  fontScale: number,
): number {
  return glyphCount * GLYPH_WIDTH_EM * wholeFont * fontScale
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

  // The owned slot width (see the ownership contract above). The latch is
  // established only when a layout reports MORE room than the current
  // content needs (with margin for estimate error) — the parent-granted
  // slot — and never reset by a formatted-value change. A content-sized
  // row (its own width IS its need) never latches, so a later longer
  // value simply renders at the base scale and the parent re-flows.
  const [availableWidth, setAvailableWidth] = useState<number | null>(null)
  const slotRef = useRef<number | null>(null)
  const onRowLayout = (width: number): void => {
    if (
      slotRef.current == null ||
      width > Math.max(slotRef.current, renderedContentWidth * SLOT_MARGIN)
    ) {
      slotRef.current = width
      setAvailableWidth(width)
    }
  }

  // The §8.1 bounded adjustment: estimate the rendered width at the base
  // scale (tabular glyph metrics) and scale BOTH parts by the same factor
  // so the complete amount fits the measured slot — never an ellipsis
  // while the bound can still deliver a readable size. The scale is a
  // PURE function of (owned slot, current estimate): it recomputes in the
  // same render pass a new value arrives in — no measurement cycle.
  const glyphCount = missing
    ? 1
    : whole.length + 1 + (decimals != null ? decimals.length + 1 : 0)
  const baseWidth = glyphCount * GLYPH_WIDTH_EM * scale.whole
  const fontScale =
    availableWidth == null || baseWidth <= availableWidth
      ? 1
      : Math.max(MIN_SCALE, Math.min(1, availableWidth / baseWidth))
  const renderedContentWidth = estimatedContentWidth(glyphCount, scale.whole, fontScale)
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
