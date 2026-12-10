// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * HistoricalFYBanner — the mobile mirror of the web target's persistent,
 * clear historical-mode indicator (mandate §7/§8):
 *
 *   Viewing FY 2025–26 · Read only · Return to current FY
 *
 * The banner is the ONLY surface that reads the browsed year's row (the FY
 * list loads solely while historical mode is active — never as part of
 * normal startup), and it renders at the top of every FY-scoped surface
 * (the dashboard, the registers, the analytics workspace, the financial-year
 * screen) so the browsing state stays visible across FY-scoped navigation.
 * It is pure PRESENTATION — never a data-fetching prerequisite for any
 * screen. The backend re-validates the explicit `fy` on every request, so a
 * closed year remains read-only regardless of the client context.
 */
import { ArrowLeft, Lock } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import { fyLabel } from '@fusion-one/core'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { FONT, SPACE, WARNING } from '@/theme/tokens'
import { withAlpha } from '@/ui/color'

export function HistoricalFYBanner() {
  const { fy, isHistorical, historicalYear, returnToCurrent } = useHistoricalFY()

  // Only render while historical mode is active (the banner IS the clear
  // persistent state; normal operation renders nothing).
  if (!isHistorical || fy == null) return null

  // The browsed year's label — from the backend's FY list (the web banner's
  // exact derivation + fallback copy while the row resolves).
  const label = historicalYear ? fyLabel(historicalYear.start_date, historicalYear.end_date) : 'Selected FY'

  return (
    <View
      accessibilityRole="alert"
      style={styles.banner}
    >
      <Lock size={14} color={WARNING} />
      <Text style={styles.text} numberOfLines={1}>
        Viewing <Text style={styles.strong}>{label}</Text>
        {' · '}
        <Text>Read only</Text>
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Return to current financial year"
        onPress={returnToCurrent}
        hitSlop={SPACE.xs}
        style={({ pressed }) => [styles.returnButton, pressed && styles.returnPressed]}
      >
        <ArrowLeft size={13} color={WARNING} />
        <Text style={styles.returnLabel} numberOfLines={1}>
          Return to current FY
        </Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: withAlpha(WARNING, 0.3),
    backgroundColor: withAlpha(WARNING, 0.08),
    borderRadius: 6,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  text: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: withAlpha(WARNING, 0.95),
  },
  strong: {
    fontWeight: '700',
  },
  returnButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    minHeight: 32,
  },
  returnPressed: {
    opacity: 0.7,
  },
  returnLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: withAlpha(WARNING, 1),
    textDecorationLine: 'underline',
  },
})
