// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * analytics/charts.tsx — the Analytics workspace's chart primitives (the
 * native renderings of the web target's analytics chart family; no chart
 * library — react-native-svg draws the exact same shapes over the design
 * tokens).
 *
 *   TrendChart  — re-exported from the dashboard's chart module: the ONE
 *                 native trend implementation (the permanent-frame grouped
 *                 bar chart the dashboard established — identical geometry
 *                 through pending, empty, error and populated states);
 *   DonutChart  — composition donut with legend + center total (the
 *                 payment-state split, the stock composition);
 *   BarList     — ranked horizontal bars (top products / customers);
 *   AgeingBars  — the four bucket bars with counts + amounts and a total
 *                 row.
 *
 * Every chart renders an accessible wrapper (role image + label), mirrors
 * the web geometry (viewBoxes, radii, paddings) and degrades to a
 * meaningful honest empty state — never a fabricated zero axis, never an
 * invented bar.
 */
import Svg, { Circle, G } from 'react-native-svg'
import { StyleSheet, Text, View } from 'react-native'

import { CHART, BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { withAlpha } from '@/ui/color'
import { money, moneyCompact, count } from './format'

// The ONE native trend implementation is the dashboard's — the analytics
// tabs compose it (the mobile target keeps ONE chart engine, exactly like
// the web target composes its shared charts module from both workspaces).
export { TrendChart, ChartLegend, type TrendSeries } from '@/features/dashboard/charts'

// ── Palette (the app's established series register, from the tokens) ────────

/** The Analytics series colors — the exact register the web SERIES keeps. */
export const SERIES = {
  sales: CHART.sales,
  purchases: CHART.purchases,
  moneyIn: CHART.moneyIn,
  moneyOut: CHART.moneyOut,
  paid: CHART.moneyIn,
  partial: CHART.partial,
  unpaid: CHART.moneyOut,
  regular: CHART.sales,
  tradeIn: CHART.tradeIn,
} as const

/** The shared ring-arc derivation (the web ringArcs — one source of truth). */
export interface RingArc {
  dash: number
  offset: number
  fraction: number
}

export function ringArcs(values: number[], circumference: number): RingArc[] {
  const total = values.reduce((a, v) => a + v, 0)
  let offset = 0
  return values.map((value) => {
    const fraction = total > 0 ? value / total : 0
    const dash = fraction * circumference
    const arc = { dash, offset, fraction }
    offset += dash
    return arc
  })
}

// ── The shared empty presentation (the web ChartEmpty) ───────────────────────

function ChartEmpty({ message }: { message: string }) {
  return (
    <View style={styles.emptyWrap}>
      <Text style={styles.emptyText}>{message}</Text>
    </View>
  )
}

// ── DonutChart — composition with legend + center total ─────────────────────

export interface DonutSegment {
  label: string
  value: number
  color: string
}

export interface DonutChartProps {
  segments: DonutSegment[]
  /** Complete accessible description of the composition. */
  accessibilityLabel: string
  /** The legend header's label (e.g. "Invoiced in period"). */
  centerLabel: string
  /** The legend header's value (the authoritative total). */
  centerValue: string
  emptyMessage: string
}

const DONUT_R = 52
const DONUT_C = 2 * Math.PI * DONUT_R
const DONUT_STROKE = 18

export function DonutChart({
  segments,
  accessibilityLabel,
  centerLabel,
  centerValue,
  emptyMessage,
}: DonutChartProps) {
  const total = segments.reduce((a, s) => a + s.value, 0)
  if (total <= 0) return <ChartEmpty message={emptyMessage} />

  const arcs = ringArcs(
    segments.map((s) => s.value),
    DONUT_C,
  ).map((arc, i) => ({ ...segments[i], dash: arc.dash, offset: arc.offset }))

  return (
    <View accessibilityRole="image" accessibilityLabel={accessibilityLabel} style={styles.donutWrap}>
      <Svg width={140} height={140} viewBox="0 0 140 140">
        {/* The web rotation: the arcs start at 12 o'clock. */}
        <G transform="rotate(-90 70 70)">
          <Circle cx={70} cy={70} r={DONUT_R} fill="none" stroke={SURFACE_BACKGROUND} strokeWidth={DONUT_STROKE} />
          {arcs.map((a) => (
            <Circle
              key={a.label}
              cx={70}
              cy={70}
              r={DONUT_R}
              fill="none"
              stroke={a.color}
              strokeWidth={DONUT_STROKE}
              strokeDasharray={`${a.dash} ${DONUT_C - a.dash}`}
              strokeDashoffset={-a.offset}
            />
          ))}
        </G>
      </Svg>
      <View style={styles.donutLegend}>
        <View style={styles.legendHeader}>
          <Text style={styles.legendHeaderLabel} numberOfLines={1}>
            {centerLabel}
          </Text>
          <Text style={styles.legendHeaderValue} numberOfLines={1}>
            {centerValue}
          </Text>
        </View>
        {segments.map((s) => (
          <View key={s.label} style={styles.legendRow}>
            <View style={[styles.legendSwatch, { backgroundColor: s.color }]} />
            <Text style={styles.legendLabel} numberOfLines={1}>
              {s.label}
            </Text>
            <Text style={styles.legendPercent}>{Math.round((s.value / total) * 100)}%</Text>
            <Text style={styles.legendValue} numberOfLines={1}>
              {moneyCompact(s.value)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  )
}

// ── BarList — ranked horizontal bars ─────────────────────────────────────────

export interface BarListItem {
  label: string
  sublabel?: string
  value: number
  valueLabel: string
  color?: string
}

export interface BarListProps {
  items: BarListItem[]
  accessibilityLabel: string
  emptyMessage: string
}

export function BarList({ items, accessibilityLabel, emptyMessage }: BarListProps) {
  if (items.length === 0) return <ChartEmpty message={emptyMessage} />
  const max = Math.max(...items.map((i) => i.value), 1)
  return (
    <View accessibilityRole="list" accessibilityLabel={accessibilityLabel} style={styles.barList}>
      {items.map((item, i) => (
        <View key={`${item.label}-${i}`} style={styles.barItem} accessibilityRole="listitem">
          <View style={styles.barItemHead}>
            <Text style={styles.barItemLabel} numberOfLines={1}>
              {item.label}
            </Text>
            <Text style={styles.barItemValue} numberOfLines={1}>
              {item.valueLabel}
            </Text>
          </View>
          <View style={styles.barTrack}>
            <View
              style={[
                styles.barFill,
                {
                  width: `${Math.max(2, (item.value / max) * 100)}%`,
                  backgroundColor: item.color ?? SERIES.sales,
                },
              ]}
            />
          </View>
          {item.sublabel != null ? (
            <Text style={styles.barSublabel} numberOfLines={1}>
              {item.sublabel}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  )
}

// ── AgeingBars — the four bucket bars with counts + amounts ──────────────────

export interface AgeingBar {
  label: string
  count: number
  amount: number
}

export interface AgeingBarsProps {
  buckets: AgeingBar[]
  accessibilityLabel: string
  color?: string
  emptyMessage: string
}

export function AgeingBars({ buckets, accessibilityLabel, color = SERIES.sales, emptyMessage }: AgeingBarsProps) {
  const total = buckets.reduce((a, b) => a + b.amount, 0)
  const totalCount = buckets.reduce((a, b) => a + b.count, 0)
  if (totalCount === 0) return <ChartEmpty message={emptyMessage} />
  const max = Math.max(...buckets.map((b) => b.amount), 1)
  return (
    <View accessibilityRole="image" accessibilityLabel={accessibilityLabel} style={styles.ageing}>
      {buckets.map((b) => (
        <View key={b.label} style={styles.ageingItem}>
          <View style={styles.ageingHead}>
            <Text style={styles.ageingLabel} numberOfLines={1}>
              {b.label}
            </Text>
            <Text style={styles.ageingCount}>
              {count(b.count)} {b.count === 1 ? 'item' : 'items'}
            </Text>
          </View>
          <View style={styles.ageingBarRow}>
            <View style={styles.ageingTrack}>
              <View
                style={[
                  styles.ageingFill,
                  {
                    width: `${Math.max(2, (b.amount / max) * 100)}%`,
                    // The web rule: the heaviest bucket renders in the
                    // financial-alert tone (amount ≥ 75% of the scale).
                    backgroundColor: b.amount >= max * 0.75 ? SERIES.moneyOut : color,
                  },
                ]}
              />
            </View>
            <Text style={styles.ageingAmount} numberOfLines={1}>
              {money(b.amount)}
            </Text>
          </View>
        </View>
      ))}
      <View style={styles.ageingTotal}>
        <Text style={styles.ageingTotalLabel}>Total</Text>
        <Text style={styles.ageingTotalValue}>{money(total)}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: SPACE.xl,
  },
  emptyText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    maxWidth: 280,
  },
  donutWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.lg,
    flexWrap: 'wrap',
  },
  donutLegend: {
    flex: 1,
    minWidth: 160,
    gap: SPACE.sm,
  },
  legendHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: withAlpha(BORDER, 0.6),
    paddingBottom: SPACE.sm,
  },
  legendHeaderLabel: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  legendHeaderValue: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  legendSwatch: {
    width: 10,
    height: 10,
    borderRadius: 2,
  },
  legendLabel: {
    flexShrink: 1,
    flex: 1,
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  legendPercent: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  legendValue: {
    minWidth: 72,
    textAlign: 'right',
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  barList: {
    gap: SPACE.md,
  },
  barItem: {
    gap: SPACE.xs,
  },
  barItemHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  barItemLabel: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  barItemValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  barTrack: {
    height: 6,
    borderRadius: RADIUS.pill,
    overflow: 'hidden',
    backgroundColor: SURFACE_BACKGROUND,
  },
  barFill: {
    height: '100%',
    borderRadius: RADIUS.pill,
  },
  barSublabel: {
    fontSize: 10,
    color: TEXT_SECONDARY,
  },
  ageing: {
    gap: SPACE.md,
  },
  ageingItem: {
    gap: SPACE.xs,
  },
  ageingHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  ageingLabel: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  ageingCount: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  ageingBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  ageingTrack: {
    flex: 1,
    height: 8,
    borderRadius: RADIUS.pill,
    overflow: 'hidden',
    backgroundColor: SURFACE_BACKGROUND,
  },
  ageingFill: {
    height: '100%',
    borderRadius: RADIUS.pill,
  },
  ageingAmount: {
    minWidth: 88,
    textAlign: 'right',
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  ageingTotal: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderTopWidth: 1,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingTop: SPACE.sm,
  },
  ageingTotalLabel: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_SECONDARY,
  },
  ageingTotalValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
})
