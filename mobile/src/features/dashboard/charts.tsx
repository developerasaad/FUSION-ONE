// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The dashboard chart primitives of the mobile application — the native
 * SVG renderings of the web target's two dashboard visualizations (no
 * chart library: react-native-svg draws the exact same shapes).
 *
 *   TrendChart     — the Business Activity graph: grouped bars over
 *                    chronological, zero-filled, backend-computed buckets
 *                    in a permanent frame (grid, currency-axis region, zero
 *                    baseline, timeline, legend) — identical geometry in
 *                    pending, empty, error and populated states; only the
 *                    bars, the axis values, the timeline labels and the
 *                    state indication are dynamic;
 *   SettlementArc  — the Payment Overview's 180° settlement semicircle:
 *                    the settled portion in the soft violet gradient over
 *                    the pale-lavender outstanding track, the authoritative
 *                    backend percentage inside.
 *
 * Every chart renders an accessible wrapper (role image + label), mirrors
 * the web geometry (viewBoxes, radii, paddings) exactly, and degrades to
 * meaningful honest states — never a fabricated zero axis, never an
 * invented bar.
 */
import { useId, useState } from 'react'
import Svg, { Defs, LinearGradient, Line, Path, Rect, Stop, Text as SvgText } from 'react-native-svg'
import { StyleSheet, Text, View } from 'react-native'
import type { ReactNode } from 'react'

import { formatMoney } from '@fusion-one/core'
import { BORDER, CHART, FONT, SPACE, SURFACE_BACKGROUND, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'

// ── Compact axis money (Indian scale: k / L / Cr — the web's format) ─────────

function moneyCompact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1_00_00_000) return `${trim(n / 1_00_00_000)} Cr`
  if (abs >= 1_00_000) return `${trim(n / 1_00_000)} L`
  if (abs >= 1_000) return `${trim(n / 1_000)} k`
  return trim(n)
}

function trim(n: number): string {
  const rounded = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10
  return rounded.toLocaleString('en-IN', { maximumFractionDigits: 1 })
}

/** Rounds a chart max up to a pleasant axis ceiling (the web derivation). */
function niceCeil(value: number): number {
  if (value <= 10) return 10
  const mag = 10 ** Math.floor(Math.log10(value))
  const scaled = value / mag
  const nice = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10
  return nice * mag
}

// ── TrendChart — the permanent-frame grouped bar chart ───────────────────────

export interface TrendSeries {
  key: string
  label: string
  color: string
  /** Per-bucket values. null = not yet resolved: the frame renders with no
   *  bars and no axis values — never fabricated zeros. */
  values: number[] | null
}

export interface TrendChartProps {
  /** Bucket labels (e.g. "Apr 2026" monthly, "12 Oct 2026" daily). null =
   *  the authoritative timeline is not yet resolved: the frame keeps its
   *  geometry, the axis simply has no labels yet. */
  points: string[] | null
  series: TrendSeries[]
  /** Render only every Nth axis label (display density only, never data
   *  loss). */
  labelStride?: number
  /** Shown centered in the plot area when the dataset RESOLVES to
   *  all-zero (a confirmed empty period — never while unresolved). */
  emptyMessage: string
  /** Optional inline content centered in the EXISTING plot area (an
   *  error + Retry, a loading notice) — an absolute overlay, so it never
   *  changes the chart's geometry. */
  overlay?: ReactNode
  /** Complete accessible description of the chart. */
  accessibilityLabel: string
}

const TREND_W = 640
const TREND_H = 220
const TREND_PAD = { top: 10, right: 8, bottom: 26, left: 52 }

export function TrendChart({
  points,
  series,
  labelStride = 1,
  emptyMessage,
  overlay,
  accessibilityLabel,
}: TrendChartProps) {
  const resolved = series.every((s) => s.values != null)
  const hasData = resolved && series.some((s) => (s.values ?? []).some((v) => v > 0))
  const confirmedEmpty = resolved && !hasData

  const plotW = TREND_W - TREND_PAD.left - TREND_PAD.right
  const plotH = TREND_H - TREND_PAD.top - TREND_PAD.bottom
  const max = Math.max(1, ...series.flatMap((s) => s.values ?? [0]))
  const niceMax = niceCeil(max)
  const pointList = points ?? []
  const groupW = pointList.length > 0 ? plotW / pointList.length : plotW
  const barW = Math.min(18, (groupW * 0.62) / Math.max(series.length, 1))

  // Y gridlines: 4 divisions, at the same positions in every state.
  const gridlines = [0.25, 0.5, 0.75, 1].map((f) => TREND_PAD.top + plotH - plotH * f)
  const baselineY = TREND_PAD.top + plotH

  // The Svg scales its viewBox to the measured container width (aspect
  // preserved; a safe default width stands in until layout settles).
  const [containerWidth, setContainerWidth] = useState(360)
  const chartHeight = Math.max(120, Math.round((containerWidth * TREND_H) / TREND_W))

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={styles.trendWrap}
      onLayout={(e) => setContainerWidth(e.nativeEvent.layout.width)}
    >
      {/* The ONE permanent chart frame — populated, empty, pending and
          error states all render through it (identical geometry). */}
      <View style={styles.chartFrame}>
        <Svg width={containerWidth} height={chartHeight} viewBox={`0 0 ${TREND_W} ${TREND_H}`}>
          {gridlines.map((y, i) => (
            <Line
              key={`grid-${i}`}
              x1={TREND_PAD.left}
              y1={y}
              x2={TREND_W - TREND_PAD.right}
              y2={y}
              stroke={SURFACE_BACKGROUND}
              strokeWidth={1}
            />
          ))}
          {/* The currency-axis VALUES exist only where the data resolved to
              a nonzero scale — an all-zero or pending dataset never invents
              nonzero axis amounts. */}
          {resolved && hasData
            ? gridlines.map((y, i) => (
                <SvgText
                  key={`axis-${i}`}
                  x={TREND_PAD.left - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize={9}
                  fill={TEXT_DISABLED}
                >
                  {moneyCompact((niceMax * (i + 1)) / 4)}
                </SvgText>
              ))
            : null}
          {/* The neutral zero scale: a confirmed-empty dataset states the
              baseline's actual value (0) and nothing else. */}
          {confirmedEmpty ? (
            <SvgText x={TREND_PAD.left - 6} y={baselineY + 3} textAnchor="end" fontSize={9} fill={TEXT_DISABLED}>
              0
            </SvgText>
          ) : null}
          <Line
            x1={TREND_PAD.left}
            y1={baselineY}
            x2={TREND_W - TREND_PAD.right}
            y2={baselineY}
            stroke={BORDER}
            strokeWidth={1}
          />
          {/* The grouped bars. Zero values render no bar: height 0, fully
              transparent — never an artificial minimum-height bar. */}
          {pointList.flatMap((label, i) =>
            series.map((s, si) => {
              const vals = s.values
              if (!vals) return null
              const v = vals[i] ?? 0
              const cx = TREND_PAD.left + groupW * i + groupW / 2
              const totalBars = series.length
              const h = v > 0 ? Math.max(2, (v / niceMax) * plotH) : 0
              const x = cx - (totalBars * barW) / 2 + si * barW
              const y = baselineY - h
              return (
                <Rect
                  key={`${s.key}-${label}-${i}`}
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={2}
                  fill={s.color}
                  opacity={v > 0 ? 1 : 0}
                />
              )
            }),
          )}
          {/* The displayed timeline labels. */}
          {pointList.map((label, i) => {
            const cx = TREND_PAD.left + groupW * i + groupW / 2
            const showLabel = i % labelStride === 0 || i === pointList.length - 1
            if (!showLabel) return null
            return (
              <SvgText key={`label-${label}-${i}`} x={cx} y={TREND_H - 10} textAnchor="middle" fontSize={9} fill={TEXT_DISABLED}>
                {label}
              </SvgText>
            )
          })}
        </Svg>
        {/* The plot-area state indication — absolutely positioned inside the
            EXISTING plot region, so the empty caption, a loading notice or
            an inline error can appear without changing the chart's
            geometry. */}
        {confirmedEmpty || overlay ? (
          <View style={styles.overlay} pointerEvents="box-none">
            {confirmedEmpty ? <Text style={styles.emptyText}>{emptyMessage}</Text> : null}
            {overlay}
          </View>
        ) : null}
      </View>
      {series.length > 1 ? <ChartLegend series={series} /> : null}
    </View>
  )
}

// ── SettlementArc — the 180° settlement semicircle ─────────────────────────

/** The arc's geometry: a 180° upper semicircle of radius R centered at the
 *  baseline — viewBox 200×104 leaves balanced whitespace for the stroke
 *  (the web geometry, mirrored exactly). */
const SETTLEMENT_R = 80
const SETTLEMENT_CX = 100
const SETTLEMENT_CY = 96
const SETTLEMENT_STROKE = 12

export interface SettlementArcProps {
  /** The settled fraction, 0–1 — derived from the BACKEND percentage
   *  (paidPercentage / 100). null renders the neutral no-data track. */
  fraction: number | null
  /** The prominent center figure (e.g. "78%" / "—"). */
  centerValue: string
  /** The restrained label under the center figure (e.g. "Collected"). */
  centerLabel: string
  /** Complete accessible description of the financial values + state. */
  accessibilityLabel: string
}

export function SettlementArc({ fraction, centerValue, centerLabel, accessibilityLabel }: SettlementArcProps) {
  // useId keeps gradient identifiers unique across simultaneous instances.
  const gradientId = `settlement-gradient-${useId()}`
  const settled = fraction !== null && fraction > 0
  const clamped = fraction !== null ? Math.min(Math.max(fraction, 0), 1) : 0
  // The settled stroke: an arc of angle `theta = clamped·180°` starting at
  // the LEFT baseline end sweeping clockwise over the top.
  const theta = clamped * Math.PI
  const startX = SETTLEMENT_CX - SETTLEMENT_R
  const startY = SETTLEMENT_CY
  const endX = SETTLEMENT_CX - SETTLEMENT_R * Math.cos(theta)
  const endY = SETTLEMENT_CY - SETTLEMENT_R * Math.sin(theta)
  // An SVG arc's sweep flag 1 draws clockwise (left → top → right here);
  // large-arc 0 is correct for every θ ≤ 180°.
  const settledPath = settled
    ? `M ${startX} ${startY} A ${SETTLEMENT_R} ${SETTLEMENT_R} 0 0 1 ${endX.toFixed(3)} ${endY.toFixed(3)}`
    : null

  return (
    <View accessibilityRole="image" accessibilityLabel={accessibilityLabel} style={styles.arcWrap}>
      <Svg width={200} height={104} viewBox="0 0 200 104">
        <Defs>
          {/* The soft violet gradient for the settled portion — scoped to
              this instance via useId (multiple arcs never collide). */}
          <LinearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor={CHART.settlementGradientStart} />
            <Stop offset="50%" stopColor={CHART.settlementGradientMid} />
            <Stop offset="100%" stopColor={CHART.settlementGradientEnd} />
          </LinearGradient>
        </Defs>
        {/* The outstanding track: pale lavender when settlement data
            exists, the neutral muted track when none does (an empty period
            implies neither 0% nor 100%). */}
        <Path
          d={`M ${startX} ${startY} A ${SETTLEMENT_R} ${SETTLEMENT_R} 0 0 1 ${SETTLEMENT_CX + SETTLEMENT_R} ${startY}`}
          fill="none"
          stroke={fraction === null ? BORDER : CHART.settlementTrackOutstanding}
          strokeWidth={SETTLEMENT_STROKE}
          strokeLinecap="round"
        />
        {/* The settled portion: 0% renders nothing (no artifact); 100%
            coincides with the track's right end (no gap, no clipping). */}
        {settled && settledPath != null ? (
          <Path
            d={settledPath}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth={SETTLEMENT_STROKE}
            strokeLinecap="round"
          />
        ) : null}
      </Svg>
      {/* The center figure + restrained supporting label, in the WIDE part
          of the semicircle (the lower band near the baseline — at the arc's
          waist the text would collide with the stroke). */}
      <View style={styles.arcCenter} pointerEvents="none">
        <Text style={styles.arcValue}>{centerValue}</Text>
        <Text style={styles.arcLabel}>{centerLabel}</Text>
      </View>
    </View>
  )
}

// ── The frame's presentation pairs (the card composes; the chart owns the
//    geometry) ────────────────────────────────────────────────────────────────

export function ChartLegend({ series }: { series: TrendSeries[] }) {
  return (
    <View style={styles.legend}>
      {series.map((s) => (
        <View key={s.key} style={styles.legendItem} accessibilityLabel={`${s.label} series`}>
          <View style={[styles.legendSwatch, { backgroundColor: s.color }]} />
          <Text style={styles.legendLabel}>{s.label}</Text>
        </View>
      ))}
    </View>
  )
}

/** The full-money formatter the totals footer renders with (en-IN, two
 *  decimals — the ONE core formatter). */
export const chartMoney = formatMoney

const styles = StyleSheet.create({
  trendWrap: {
    alignSelf: 'stretch',
  },
  chartFrame: {
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: '12%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACE.lg,
  },
  emptyText: {
    fontSize: FONT.body,
    color: TEXT_DISABLED,
    textAlign: 'center',
    maxWidth: 280,
  },
  legend: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.lg,
    paddingTop: SPACE.xs,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
  },
  legendSwatch: {
    width: 10,
    height: 10,
    borderRadius: 2,
  },
  legendLabel: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_SECONDARY,
  },
  arcWrap: {
    alignItems: 'center',
    width: 200,
  },
  arcCenter: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '38%',
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.xs,
  },
  arcValue: {
    fontSize: FONT.title,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  arcLabel: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_DISABLED,
  },
})
