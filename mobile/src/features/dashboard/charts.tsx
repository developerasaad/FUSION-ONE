// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The dashboard chart primitives of the mobile application — the native
 * SVG renderings of the web target's two dashboard visualizations (no
 * chart library: react-native-svg draws the exact same shapes).
 *
 *   TrendChart     — the Business Activity graph: grouped bars over
 *                    chronological, zero-filled, backend-computed buckets
 *                    in a permanent frame (grid, currency-axis region,
 *                    zero baseline, timeline, legend) — identical geometry
 *                    in pending, empty, error and populated states;
 *   SettlementArc  — the Payment Overview's 180° settlement semicircle:
 *                    the settled portion in the soft violet gradient over
 *                    the pale-lavender outstanding track, the authoritative
 *                    backend percentage inside.
 *
 * THE MOBILE-NATIVE GEOMETRY (§10 — the correction of the previous
 * desktop-viewBox aspect scaling): the chart geometry is derived from the
 * ACTUAL available dimensions — the viewport width is the measured
 * content width (never a desktop aspect ratio, never an assumed
 * default), the plot height is a deliberate phone-appropriate band
 * (244dp), and every coordinate (paddings, bars, labels) is computed in
 * dp at 1:1. Dense daily timelines (up to 31 buckets) keep usable bar
 * widths through a minimum group width with horizontal scrolling — never
 * squeezed into unreadability; monthly timelines fit naturally.
 *
 * ONE STABLE PLOTTING VIEWPORT (the ownership contract): the horizontal
 * ScrollView wrapper is part of the chart's permanent structure in
 * EVERY state — pending, empty and populated content all render through
 * the same component tree, so data arriving never swaps the structure
 * (the viewport width and the scrollable content width are DISTINCT:
 * the viewport is the measured card width; the content extends beyond
 * it only when the dense timeline's minimum group widths require it, and
 * then the same wrapper scrolls).
 *
 * AXIS LABELS (the collision-proof density rule): the displayed label is
 * the ABBREVIATION the timeline actually has room for — monthly buckets
 * render their three-letter month ("Apr"), daily buckets their day
 * number ("12") — while the FULL authoritative label stays on the tap
 * inspection tooltip and the accessibility description (every data
 * bucket is preserved; only the printed axis text abbreviates). The
 * printed density is derived from the MEASURED plot width and the
 * label's own text requirement — never a fixed point-count heuristic.
 */
import { useEffect, useId, useState } from 'react'
import Svg, { Circle, Defs, LinearGradient, Line, Path, Rect, Stop, Text as SvgText } from 'react-native-svg'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { ReactNode } from 'react'

import { formatMoney } from '@fusion-one/core'
import { BORDER, CHART, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'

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
  /** Bucket labels (the FULL authoritative form — e.g. "Apr 2026" monthly,
   *  "12 Oct 2026" daily). null = the authoritative timeline is not yet
   *  resolved: the frame keeps its geometry, the axis simply has no labels
   *  yet. The FULL label stays available to the inspection tooltip and
   *  accessibility; the printed axis abbreviates it to fit. */
  points: string[] | null
  series: TrendSeries[]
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

/** The deliberate phone-appropriate plot band (dp) — the §10.1 correction
 *  of the aspect-ratio-scaled desktop frame (88dp usable plot on a 360dp
 *  screen) to a genuinely readable 244dp. */
const PLOT_HEIGHT = 244
/** The frame paddings (dp at 1:1 — no viewBox aspect mapping at all). */
const PAD = { top: 10, right: 8, bottom: 26, left: 42 }
const CHART_HEIGHT = PLOT_HEIGHT + PAD.top + PAD.bottom
/** The minimum group width a dense timeline keeps before the chart
 *  scrolls horizontally (§10.3 — usable bar widths over squeezed density). */
const MIN_GROUP_W = 24
/** The estimated advance width of one axis-label glyph at the label font
 * size (tabular numerals ≈ 0.6em at fontSize 9 ≈ 5.4dp). */
const LABEL_GLYPH_W = 5.4
/** The minimum breathing room between two adjacent printed labels (dp). */
const LABEL_GAP = 6

/** The printed axis abbreviation of a FULL authoritative bucket label —
 * monthly ("Apr 2026") prints its three-letter month; daily ("12 Oct
 * 2026") prints its day number. An unrecognized form prints verbatim
 * (never a fabricated abbreviation). */
function axisLabel(full: string): string {
  const monthly = /^([A-Za-z]{3,})\s+(\d{4})$/.exec(full)
  if (monthly) return monthly[1].slice(0, 3)
  const daily = /^(\d{1,2})\s+[A-Za-z]{3,}\s+\d{4}$/.exec(full)
  if (daily) return daily[1]
  return full
}

export function TrendChart({
  points,
  series,
  emptyMessage,
  overlay,
  accessibilityLabel,
}: TrendChartProps) {
  // The measured viewport width — null until the container's first layout
  // (no assumed default: a guessed 360dp on a 320dp screen is exactly the
  // wrong-width flash the ownership contract forbids). The permanent frame
  // renders from the first frame; its SVG geometry engages once measured.
  const [viewportWidth, setViewportWidth] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(null)

  const resolved = series.every((s) => s.values != null)
  const hasData = resolved && series.some((s) => (s.values ?? []).some((v) => v > 0))
  const confirmedEmpty = resolved && !hasData
  const pointList = points ?? []

  // THE DP-NATIVE GEOMETRY (viewport vs. content): the VIEWPORT is the
  // measured container width; the CONTENT width is the larger of that and
  // the dense timeline's minimum group widths. Before the first
  // measurement the content stays empty (no fabricated width) and the
  // permanent structure (frame wrapper, legend) is already in place.
  const measured = viewportWidth ?? 0
  const contentForBuckets = PAD.left + PAD.right + Math.max(pointList.length, 1) * MIN_GROUP_W
  const chartW = viewportWidth == null ? 0 : Math.max(measured, contentForBuckets)
  const plotW = chartW - PAD.left - PAD.right
  const groupW = pointList.length > 0 ? plotW / pointList.length : plotW
  const barW = Math.min(22, (groupW * 0.62) / Math.max(series.length, 1))

  // The printed-label density from the ACTUAL geometry: a label (plus its
  // breathing room) must fit one group width times the stride — derived per
  // timeline from the measured plot, never a fixed point-count heuristic.
  // The final bucket prints only when it clears the previous printed one
  // by half a stride (no forced-last collision).
  const axisLabels = pointList.map(axisLabel)
  const widestLabel = axisLabels.reduce(
    (max, label) => Math.max(max, label.length * LABEL_GLYPH_W),
    0,
  )
  const stride =
    pointList.length > 0 && groupW > 0
      ? Math.max(1, Math.ceil((widestLabel + LABEL_GAP) / groupW))
      : 1

  const max = Math.max(1, ...series.flatMap((s) => s.values ?? [0]))
  const niceMax = niceCeil(max)

  // Y gridlines: 4 divisions, at the same positions in every state (dp).
  const gridlines = [0.25, 0.5, 0.75, 1].map((f) => PAD.top + PLOT_HEIGHT - PLOT_HEIGHT * f)
  const baselineY = PAD.top + PLOT_HEIGHT

  // A new timeline resets any stale selection (bucket indices changed).
  const timelineIdentity = pointList.join('|')
  useEffect(() => {
    setSelected(null)
  }, [timelineIdentity])

  const groupCenter = (i: number): number => PAD.left + groupW * i + groupW / 2

  // The tap-inspection tooltip's values (exact authoritative money).
  const selectedPoint = selected != null ? (pointList[selected] ?? null) : null
  const tooltipLeft =
    selected != null
      ? Math.min(
          Math.max(groupCenter(selected) - 80, PAD.left + 4),
          chartW - PAD.right - 164,
        )
      : 0

  const frame = (
    <View accessibilityRole="image" accessibilityLabel={accessibilityLabel} style={styles.chartFrame}>
      {/* The ONE permanent chart frame — populated, empty, pending and
          error states all render through it (identical dp geometry). The
          frame is content-sized inside the scroll wrapper (the Svg's own
          explicit width) — the viewport wrapper OUTSIDE owns the measured
          available width. */}
        <Svg width={chartW} height={CHART_HEIGHT} viewBox={`0 0 ${chartW} ${CHART_HEIGHT}`}>
          {gridlines.map((y, i) => (
            <Line
              key={`grid-${i}`}
              x1={PAD.left}
              y1={y}
              x2={chartW - PAD.right}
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
                  x={PAD.left - 6}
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
            <SvgText x={PAD.left - 6} y={baselineY + 3} textAnchor="end" fontSize={9} fill={TEXT_DISABLED}>
              0
            </SvgText>
          ) : null}
          <Line
            x1={PAD.left}
            y1={baselineY}
            x2={chartW - PAD.right}
            y2={baselineY}
            stroke={BORDER}
            strokeWidth={1}
          />
          {/* The grouped bars. Zero values render no bar: height 0, fully
              transparent — never an artificial minimum-height bar. A tap
              selection recedes the OTHER groups (native inspection
              feedback) without touching geometry. */}
          {pointList.flatMap((label, i) =>
            series.map((s, si) => {
              const vals = s.values
              if (!vals) return null
              const v = vals[i] ?? 0
              const cx = groupCenter(i)
              const totalBars = series.length
              const h = v > 0 ? Math.max(2, (v / niceMax) * PLOT_HEIGHT) : 0
              const x = cx - (totalBars * barW) / 2 + si * barW
              const y = baselineY - h
              const dimmed = selected != null && selected !== i
              return (
                <Rect
                  key={`${s.key}-${label}-${i}`}
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={2}
                  fill={s.color}
                  opacity={v > 0 ? (dimmed ? 0.35 : 1) : 0}
                />
              )
            }),
          )}
          {/* The printed timeline labels — the ABBREVIATED axis form, at
              the density the measured geometry supports (a selected group's
              label stays emphasized — the inspection anchor; the tooltip
              carries the FULL authoritative label). */}
          {pointList.map((label, i) => {
            const lastIdx = pointList.length - 1
            const clearsPrevious = i % stride === 0 || (i === lastIdx && lastIdx % stride > stride / 2)
            if (!clearsPrevious) return null
            const emphasized = selected === i
            return (
              <SvgText
                key={`label-${label}-${i}`}
                x={groupCenter(i)}
                y={CHART_HEIGHT - 10}
                textAnchor="middle"
                fontSize={emphasized ? 10 : 9}
                fontWeight={emphasized ? '600' : '400'}
                fill={emphasized ? TEXT_PRIMARY : TEXT_DISABLED}
              >
                {axisLabels[i]}
              </SvgText>
            )
          })}
        </Svg>

        {/* The native tap-inspection targets — one per bucket group,
            covering the plot column (large, arm-friendly targets); the
            plot engages once the viewport is measured. */}
        {pointList.length > 0 && viewportWidth != null ? (
          <View style={[styles.tapRow, { left: PAD.left, width: plotW, top: PAD.top, height: PLOT_HEIGHT }]}>
            {pointList.map((label, i) => (
              <Pressable
                key={`tap-${label}-${i}`}
                accessibilityLabel={`Inspect ${label}`}
                accessibilityRole="button"
                style={{ width: groupW, height: '100%' }}
                onPress={() => setSelected((prev) => (prev === i ? null : i))}
              />
            ))}
          </View>
        ) : null}

        {/* The inspection tooltip — an ABSOLUTE overlay anchored over the
            selected group (never reflows the chart, never obstructs the
            whole plot). */}
        {selected != null && selectedPoint != null ? (
          <View style={[styles.tooltip, { left: tooltipLeft, top: PAD.top + 6 }]} pointerEvents="none">
            <Text style={styles.tooltipLabel} numberOfLines={1}>
              {selectedPoint}
            </Text>
            {series.map((s) => {
              const v = s.values?.[selected] ?? 0
              return (
                <View key={s.key} style={styles.tooltipRow}>
                  <View style={[styles.tooltipSwatch, { backgroundColor: s.color }]} />
                  <Text style={styles.tooltipSeries}>{s.label}</Text>
                  <Text style={styles.tooltipValue}>{formatMoney(v)}</Text>
                </View>
              )
            })}
          </View>
        ) : null}

        {/* The plot-area state indication — absolutely positioned inside the
            EXISTING plot region, so the empty caption, a loading notice or
            an inline error can appear without changing the chart's
            geometry. */}
        {confirmedEmpty || overlay ? (
          <View style={[styles.overlay, { width: plotW, left: PAD.left }]} pointerEvents="box-none">
            {confirmedEmpty ? <Text style={styles.emptyText}>{emptyMessage}</Text> : null}
            {overlay}
          </View>
        ) : null}
    </View>
  )

  // ONE STABLE PLOTTING VIEWPORT (the ownership contract): the measured
  // width comes from the NON-scrolling outer wrapper — the viewport the
  // card grants the chart. The horizontal ScrollView is part of the
  // chart's PERMANENT structure in every state (pending, empty, populated;
  // static or dense-scrollable all render the same tree); the frame inside
  // it sizes to the CONTENT width, which extends beyond the viewport only
  // when the timeline's minimum group widths require it (a static chart
  // simply cannot scroll). The legend stays in the viewport — always
  // visible, never scrolled away.
  return (
    <View style={styles.trendWrap} onLayout={(e) => setViewportWidth(e.nativeEvent.layout.width)}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        alwaysBounceHorizontal={false}
        contentContainerStyle={styles.scrollContent}
      >
        {frame}
      </ScrollView>
      {series.length > 1 ? <ChartLegend series={series} /> : null}
    </View>
  )
}

// ── SettlementArc — the 180° settlement semicircle ─────────────────────────

/** The arc's base geometry (viewBox units) — scaled to the MEASURED
 *  available width (§10.5: large enough that the percentage and its
 *  values are immediately readable on the actual device). */
const SETTLEMENT_R = 80
const SETTLEMENT_CX = 100
const SETTLEMENT_CY = 96
const SETTLEMENT_STROKE = 12
const SETTLEMENT_VB_W = 200
const SETTLEMENT_VB_H = 104
const SETTLEMENT_MAX_W = 340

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
  // The measured available width — null until the first layout (the arc
  // itself renders only once measured; the permanent wrapper structure is
  // already mounted).
  const [containerWidth, setContainerWidth] = useState<number | null>(null)
  const arcWFinal =
    containerWidth == null
      ? 0
      : Math.min(Math.max(containerWidth - SPACE.lg * 2, 200), SETTLEMENT_MAX_W)
  const arcH = Math.round((arcWFinal * SETTLEMENT_VB_H) / SETTLEMENT_VB_W)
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
  // THE CAP DISKS (the coverage guarantee): the round cap of a stroke that
  // ends at point P is EXACTLY the disk of radius strokeWidth/2 centered at
  // P — the native renderers' stroke-cap handling of short gradient-stroked
  // arcs is the observed defect (the exposed, unfilled starting cap on
  // Android), so the caps are drawn EXPLICITLY as filled circles in the
  // gradient's own endpoint colors (the start cap in the gradient's 0%
  // color, the end cap in its 100% color — the exact colors the stroke
  // carries at those points). The settled arc therefore continuously
  // covers its starting cap whenever settlement is positive, at ANY
  // fraction — including the extremely-small-positive arc whose stroked
  // path alone degenerates to a near-zero-length segment.
  const capR = SETTLEMENT_STROKE / 2
  // Both caps render whenever settlement is positive — at 100% the end disk
  // coincides with the track's right cap (the settled arc covers it).
  const startCapVisible = settled
  const endCapVisible = settled

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={styles.arcWrap}
      onLayout={(e) => setContainerWidth(e.nativeEvent.layout.width)}
    >
      {containerWidth != null ? (
        <Svg width={arcWFinal} height={arcH} viewBox={`0 0 ${SETTLEMENT_VB_W} ${SETTLEMENT_VB_H}`}>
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
            coincides with the track's right end (no gap, no clipping). The
            explicit CAP DISKS below continuously cover the arc's starting
            cap whenever settlement is positive (the native coverage
            guarantee — see the geometry note above). */}
        {settled && settledPath != null ? (
          <>
            <Path
              d={settledPath}
              fill="none"
              stroke={`url(#${gradientId})`}
              strokeWidth={SETTLEMENT_STROKE}
              strokeLinecap="round"
            />
            {startCapVisible ? (
              <Circle cx={startX} cy={startY} r={capR} fill={CHART.settlementGradientStart} />
            ) : null}
            {endCapVisible ? (
              <Circle cx={endX} cy={endY} r={capR} fill={CHART.settlementGradientEnd} />
            ) : null}
          </>
        ) : null}
        </Svg>
      ) : null}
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
    alignSelf: 'flex-start',
    alignItems: 'flex-start',
    position: 'relative',
  },
  scrollContent: {
    flexGrow: 1,
  },
  tapRow: {
    position: 'absolute',
    flexDirection: 'row',
  },
  tooltip: {
    position: 'absolute',
    width: 160,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    paddingVertical: SPACE.xs,
    paddingHorizontal: SPACE.sm,
    gap: 2,
    elevation: 3,
    shadowOpacity: 0.12,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    shadowColor: TEXT_PRIMARY,
  },
  tooltipLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  tooltipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
  },
  tooltipSwatch: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  tooltipSeries: {
    flex: 1,
    fontSize: 10,
    color: TEXT_SECONDARY,
  },
  tooltipValue: {
    fontSize: 10,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  overlay: {
    position: 'absolute',
    top: 0,
    height: PLOT_HEIGHT + PAD.top,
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
    alignSelf: 'stretch',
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
