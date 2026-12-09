// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Analytics chart primitives — hand-rolled SVG/HTML visualizations in
 * the app's exact visual language (slate grid, indigo/violet/emerald/rose
 * series colors, tabular numbers, micro-uppercase labels). No chart
 * library: these are the only chart surfaces the workspace needs, and they
 * stay perfectly consistent with the rest of FUSION ONE's UI.
 *
 * Every chart:
 *   - renders an accessible role="img" + aria-label,
 *   - exposes native <title> tooltips on its data marks,
 *   - degrades to a meaningful empty state (never an empty frame),
 *   - draws gridlines/axes at text-[9px] slate-400 with compact money.
 */
import { cn } from '@/components/ui/utils'
import { useId } from 'react'
import { money, moneyCompact, count } from './format'

// ── Palette (the app's established series colors) ────────────────────────────────

export const SERIES = {
  sales: '#4f46e5', // indigo-600
  purchases: '#7c3aed', // violet-600
  moneyIn: '#059669', // emerald-600
  moneyOut: '#e11d48', // rose-600
  paid: '#059669',
  partial: '#d97706', // amber-600
  unpaid: '#e11d48',
  regular: '#4f46e5',
  tradeIn: '#0284c7', // sky-600
  // The Dashboard's softer presentation tones (the business-activity visual
  // refinement). The Analytics workspace keeps the established saturated
  // set above; the operational overview pairs these calmer indigo/violet
  // tones so the graph reads composed rather than harsh. One token table,
  // two presentation registers — no duplicated chart engine.
  softSales: '#7060DC',
  softPurchases: '#B48FE6',
} as const

/** The shared ring arc geometry (DonutChart's and RingChart's dash/offset
 *  computation — one source of truth for the circular primitives). */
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

// ── TrendChart — grouped bars (one or two series; daily or monthly) ─────────────

export interface TrendSeries {
  key: string
  label: string
  color: string
  /** Per-bucket values. null = not yet resolved: the frame renders
   *  with no bars and no axis values — never fabricated zeros. */
  values: number[] | null
}

export function TrendChart({
  points,
  series,
  ariaLabel,
  emptyMessage = 'No activity in this period.',
  labelStride = 1,
  structured = false,
  overlay,
}: {
  /** Bucket labels (e.g. "Apr 2026" monthly, "12 Oct 2026" daily).
   *  null = the authoritative timeline is not yet resolved: the frame
   *  keeps its geometry, the axis simply has no labels yet. */
  points: string[] | null
  series: TrendSeries[]
  ariaLabel: string
  /** Shown centered in the plot area when the dataset RESOLVES to
   *  all-zero (a confirmed empty period — never while unresolved). */
  emptyMessage?: string
  /** Render only every Nth axis label (dense daily views keep their
   *  underlying buckets — display density only, never data loss). */
  labelStride?: number
  /** The Dashboard's permanent-frame mode: the chart keeps its ENTIRE
   *  structure (grid, axis region, baseline, timeline, legend) through
   *  deferred, loading, empty, error and refresh states — only the data
   *  marks and the applicable state indication are dynamic. Analytics
   *  keeps the message-only empty presentation (structured = false). */
  structured?: boolean
  /** Optional inline content centered in the EXISTING plot area (an
   *  error + Retry, a loading notice). Absolutely positioned — it can
   *  never change the chart's geometry. */
  overlay?: React.ReactNode
}) {
  const resolved = series.every((s) => s.values != null)
  const hasData = resolved && series.some((s) => (s.values ?? []).some((v) => v > 0))

  // Analytics presentation policy (preserved): an all-zero or unresolved
  // dataset renders the plain message — never a chart frame.
  if (!structured && !hasData) return <ChartEmpty message={emptyMessage} />

  // From here ONE frame geometry serves every structured state AND the
  // populated analytics state: identical viewBox, padding, axis positions,
  // baseline, timeline and legend allocation. The dynamic elements are
  // only the bars, the axis VALUES, the timeline labels and the applicable
  // state overlay.
  const W = 640
  const H = 220
  const PAD = { top: 10, right: 8, bottom: 26, left: 52 }
  const plotW = W - PAD.left - PAD.right
  const plotH = H - PAD.top - PAD.bottom
  const max = Math.max(1, ...series.flatMap((s) => s.values ?? [0]))
  const niceMax = niceCeil(max)
  const pointList = points ?? []
  const groupW = pointList.length > 0 ? plotW / pointList.length : plotW
  const barW = Math.min(18, (groupW * 0.62) / Math.max(series.length, 1))

  // Y gridlines: 4 divisions, at the same positions in every state.
  const gridlines = [0.25, 0.5, 0.75, 1].map((f) => PAD.top + plotH - plotH * f)
  const baselineY = PAD.top + plotH

  // A confirmed-empty period: RESOLVED all-zero authoritative series.
  // Unresolved data is pending, never empty.
  const confirmedEmpty = structured && resolved && !hasData

  // The zero-based currency axis carries the full series data in a
  // visually-hidden table so screen readers get every bucket.
  const a11yRows = series.map((s) => `${s.label}: ${(s.values ?? []).map((v) => money(v)).join(', ')}`)

  return (
    <div className="relative w-full" role="img" aria-label={ariaLabel}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto select-none">
        {gridlines.map((y, i) => (
          <g key={i}>
            <line x1={PAD.left} y1={y} x2={W - PAD.right} y2={y} stroke="#f1f5f9" strokeWidth={1} />
            {/* The currency axis VALUES exist only where the data resolved
                to a nonzero scale — an all-zero or pending dataset never
                invents nonzero axis amounts. */}
            {resolved && hasData && (
              <text x={PAD.left - 6} y={y + 3} textAnchor="end" fontSize={9} fill="#94a3b8">
                {moneyCompact((niceMax * (i + 1)) / 4)}
              </text>
            )}
          </g>
        ))}
        {/* The neutral zero scale: a confirmed-empty dataset states the
            baseline's actual value (0) and nothing else. */}
        {confirmedEmpty && (
          <text x={PAD.left - 6} y={baselineY + 3} textAnchor="end" fontSize={9} fill="#94a3b8">
            0
          </text>
        )}
        <line x1={PAD.left} y1={baselineY} x2={W - PAD.right} y2={baselineY} stroke="#e2e8f0" strokeWidth={1} />

        {pointList.map((label, i) => {
          const cx = PAD.left + groupW * i + groupW / 2
          const totalBars = series.length
          const showLabel = i % labelStride === 0 || i === pointList.length - 1
          return (
            <g key={label + i}>
              {series.map((s, si) => {
                const vals = s.values
                if (!vals) return null
                const v = vals[i] ?? 0
                // Zero values render no bar: height 0, fully transparent —
                // never an artificial minimum-height bar.
                const h = v > 0 ? Math.max(2, (v / niceMax) * plotH) : 0
                const x = cx - (totalBars * barW) / 2 + si * barW
                const y = baselineY - h
                return (
                  <rect key={s.key} x={x} y={y} width={barW} height={h} rx={2} fill={s.color} opacity={v > 0 ? 1 : 0}>
                    {v > 0 && <title>{`${label} — ${s.label}: ${money(v)}`}</title>}
                  </rect>
                )
              })}
              {showLabel && (
                <text x={cx} y={H - 10} textAnchor="middle" fontSize={9} fill="#94a3b8">
                  {label}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {resolved && <p className="sr-only">{a11yRows.join('. ')}</p>}
      {series.length > 1 && <ChartLegend series={series} />}
      {/* The plot-area state indication — absolutely positioned inside the
          EXISTING plot region (above the timeline labels, below the top
          grid), so the empty caption, a loading notice or an inline error
          can appear without changing the chart's geometry. */}
      {(confirmedEmpty || overlay) && (
        <div className="absolute inset-x-0 top-0 bottom-[12%] flex flex-col items-center justify-center gap-2.5 px-4 pointer-events-none">
          {confirmedEmpty && <p className="text-xs text-slate-400 max-w-[280px] text-center">{emptyMessage}</p>}
          {overlay && <div className="pointer-events-auto">{overlay}</div>}
        </div>
      )}
    </div>
  )
}

// ── RingChart — a compact two-segment settlement ring with the
// authoritative percentage in the center (the Payment Overview card) ────

export interface RingSegment {
  label: string
  value: number
  color: string
}

export function RingChart({
  segments,
  centerValue,
  centerLabel,
  ariaLabel,
}: {
  segments: RingSegment[]
  /** The prominent center figure (e.g. "78%"). */
  centerValue: string
  centerLabel: string
  ariaLabel: string
}) {
  const R = 52
  const C = 2 * Math.PI * R
  const arcs = ringArcs(segments.map((s) => s.value), C)
  const total = segments.reduce((a, s) => a + s.value, 0)
  return (
    <div className="relative w-[140px] h-[140px] flex items-center justify-center" role="img" aria-label={ariaLabel}>
      <svg viewBox="0 0 140 140" className="w-[140px] h-[140px] shrink-0 select-none -rotate-90">
        <circle cx="70" cy="70" r={R} fill="none" stroke="#f1f5f9" strokeWidth="18" />
        {total > 0 &&
          segments.map((s, i) => (
            <circle
              key={s.label}
              cx="70"
              cy="70"
              r={R}
              fill="none"
              stroke={s.color}
              strokeWidth="18"
              strokeDasharray={`${arcs[i].dash} ${C - arcs[i].dash}`}
              strokeDashoffset={-arcs[i].offset}
            >
              <title>{`${s.label}: ${money(s.value)} (${Math.round(arcs[i].fraction * 100)}%)`}</title>
            </circle>
          ))}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-semibold text-slate-900 tabular-nums leading-none">{centerValue}</span>
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mt-1">{centerLabel}</span>
      </div>
    </div>
  )
}

// ── DonutChart — composition with legend + center total ──────────────────────

export interface DonutSegment {
  label: string
  value: number
  color: string
}

export function DonutChart({
  segments,
  ariaLabel,
  centerLabel,
  centerValue,
  emptyMessage = 'Nothing to show yet.',
}: {
  segments: DonutSegment[]
  ariaLabel: string
  centerLabel: string
  centerValue: string
  emptyMessage?: string
}) {
  const total = segments.reduce((a, s) => a + s.value, 0)
  if (total <= 0) return <ChartEmpty message={emptyMessage} />

  const R = 52
  const C = 2 * Math.PI * R
  const arcs = ringArcs(
    segments.map((s) => s.value),
    C,
  ).map((arc, i) => ({ ...segments[i], dash: arc.dash, offset: arc.offset }))

  return (
    <div className="flex flex-col sm:flex-row items-center gap-5" role="img" aria-label={ariaLabel}>
      <svg viewBox="0 0 140 140" className="w-[140px] h-[140px] shrink-0 select-none -rotate-90">
        <circle cx="70" cy="70" r={R} fill="none" stroke="#f1f5f9" strokeWidth="18" />
        {arcs.map((a) => (
          <circle
            key={a.label}
            cx="70"
            cy="70"
            r={R}
            fill="none"
            stroke={a.color}
            strokeWidth="18"
            strokeDasharray={`${a.dash} ${C - a.dash}`}
            strokeDashoffset={-a.offset}
          >
            <title>{`${a.label}: ${money(a.value)} (${Math.round((a.value / total) * 100)}%)`}</title>
          </circle>
        ))}
      </svg>
      <div className="flex-1 min-w-0 w-full space-y-2.5">
        <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 pb-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{centerLabel}</span>
          <span className="text-sm font-semibold text-slate-900 tabular-nums">{centerValue}</span>
        </div>
        {segments.map((s) => (
          <div key={s.label} className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: s.color }} />
            <span className="text-xs text-slate-600 flex-1 min-w-0 truncate">{s.label}</span>
            <span className="text-xs text-slate-400 tabular-nums shrink-0">
              {Math.round((s.value / total) * 100)}%
            </span>
            <span className="text-xs font-semibold text-slate-900 tabular-nums shrink-0 w-[92px] text-right">
              {moneyCompact(s.value)}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── BarList — ranked horizontal bars (top products / customers / methods) ────

export interface BarListItem {
  label: string
  sublabel?: string
  value: number
  valueLabel: string
  color?: string
}

export function BarList({
  items,
  ariaLabel,
  emptyMessage = 'Nothing to rank yet.',
}: {
  items: BarListItem[]
  ariaLabel: string
  emptyMessage?: string
}) {
  if (items.length === 0) return <ChartEmpty message={emptyMessage} />
  const max = Math.max(...items.map((i) => i.value), 1)
  return (
    <div className="space-y-3" role="list" aria-label={ariaLabel}>
      {items.map((item, i) => (
        <div key={`${item.label}-${i}`} className="space-y-1" role="listitem">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-xs font-medium text-slate-900 truncate">{item.label}</span>
            <span className="text-xs font-semibold text-slate-900 tabular-nums shrink-0">{item.valueLabel}</span>
          </div>
          <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.max(2, (item.value / max) * 100)}%`, backgroundColor: item.color ?? SERIES.sales }}
            />
          </div>
          {item.sublabel && <p className="text-[10px] text-slate-400">{item.sublabel}</p>}
        </div>
      ))}
    </div>
  )
}

// ── AgeingBars — the four bucket bars with counts + amounts ──────────────────

export interface AgeingBar {
  label: string
  count: number
  amount: number
}

export function AgeingBars({
  buckets,
  ariaLabel,
  color = SERIES.sales,
  emptyMessage = 'Nothing outstanding.',
}: {
  buckets: AgeingBar[]
  ariaLabel: string
  color?: string
  emptyMessage?: string
}) {
  const total = buckets.reduce((a, b) => a + b.amount, 0)
  const totalCount = buckets.reduce((a, b) => a + b.count, 0)
  if (totalCount === 0) return <ChartEmpty message={emptyMessage} />
  const max = Math.max(...buckets.map((b) => b.amount), 1)
  return (
    <div className="space-y-3" role="img" aria-label={ariaLabel}>
      {buckets.map((b) => (
        <div key={b.label} className="space-y-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-xs text-slate-600">{b.label}</span>
            <span className="text-[11px] text-slate-400 tabular-nums">
              {count(b.count)} {b.count === 1 ? 'item' : 'items'}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${Math.max(2, (b.amount / max) * 100)}%`, backgroundColor: b.amount >= max * 0.75 ? '#e11d48' : color }}
              />
            </div>
            <span className="text-xs font-semibold text-slate-900 tabular-nums w-[104px] text-right shrink-0">
              {money(b.amount)}
            </span>
          </div>
        </div>
      ))}
      <div className="flex items-baseline justify-between gap-3 pt-2 border-t border-slate-100">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total</span>
        <span className="text-xs font-semibold text-slate-900 tabular-nums">{money(total)}</span>
      </div>
    </div>
  )
}

// ── Shared bits ───────────────────────────────────────────────────────────────

function ChartLegend({ series }: { series: TrendSeries[] }) {
  return (
    <div className="flex items-center justify-center gap-4 pt-1">
      {series.map((s) => (
        <span key={s.key} className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: s.color }} />
          <span className="text-[10px] font-medium text-slate-500">{s.label}</span>
        </span>
      ))}
    </div>
  )
}

function ChartEmpty({ message }: { message: string }) {
  return (
    <div className={cn('flex items-center justify-center py-10 text-center')}>
      <p className="text-xs text-slate-400 max-w-[280px]">{message}</p>
    </div>
  )
}

// ── SettlementArc — the Payment Overview's semicircular settlement
// visualization (§ the payment-overview redesign). A dedicated presentation
// component: its visual responsibility (a 180° settlement arc) is genuinely
// different from DonutChart's/RingChart's full circle, so it lives beside
// them in the same shared chart infrastructure — no duplicate chart
// library, the same visual language.
//
// Geometry contract (checked at 0%, tiny fractions, 25/50/75%, 99.99% and
// 100%):
//   - precisely 180°: the arc runs from the left baseline end over the top
//     to the right baseline end;
//   - 0% settled renders NO settled stroke (no artifact); the neutral
//     track alone states "nothing settled";
//   - 100% renders the complete semicircle — the settled stroke's end
//     coincides with the track's end (no gap, no clipping);
//   - rounded caps: at any positive fraction the settled stroke starts at
//     the left end; a tiny settled amount reads as a small dot at that
//     end (a truthful "a little settled"), never as a fabricated arc;
//   - the gradient identifiers are useId-scoped, so multiple instances
//     never collide.
//
// The component renders geometry ONLY: the percentage value comes from the
// backend (the frontend never computes the financial ratio); the arc just
// maps that percentage to stroke geometry.

export interface SettlementArcProps {
  /** The settled fraction, 0–1 — derived from the BACKEND percentage
   *  (paidPercentage / 100). null renders the neutral no-data track. */
  fraction: number | null
  /** The prominent center figure (e.g. "78%" / "—"). */
  centerValue: string
  /** The restrained label under the center figure (e.g. "Collected"). */
  centerLabel: string
  /** Complete accessible description of the financial values + state. */
  ariaLabel: string
}

/** The arc's geometry: a 180° upper semicircle of radius R centered at the
 *  baseline — viewBox 200×104 leaves balanced whitespace for the stroke. */
const SETTLEMENT_R = 80
const SETTLEMENT_CX = 100
const SETTLEMENT_CY = 96
const SETTLEMENT_STROKE = 12
/** Neutral no-data track (empty periods, unavailable data). */
const SETTLEMENT_TRACK_NEUTRAL = '#E2E8F0'
/** Pale lavender outstanding track (the settled case). */
const SETTLEMENT_TRACK_OUTSTANDING = '#D4C9F5'

export function SettlementArc({ fraction, centerValue, centerLabel, ariaLabel }: SettlementArcProps) {
  // useId keeps gradient identifiers unique across simultaneous instances
  // (two Payment Overview arcs — sales and purchases switch — never share a
  // gradient id even if both were mounted).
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
  const settledPath =
    settled
      ? `M ${startX} ${startY} A ${SETTLEMENT_R} ${SETTLEMENT_R} 0 0 1 ${endX.toFixed(3)} ${endY.toFixed(3)}`
      : null

  return (
    <div className="relative w-[200px] flex flex-col items-center select-none" role="img" aria-label={ariaLabel}>
      <svg viewBox="0 0 200 104" className="w-[200px] h-auto">
        <defs>
          {/* The soft violet gradient for the settled portion — scoped to
              this instance via useId (multiple arcs never collide). */}
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#6250D9" />
            <stop offset="50%" stopColor="#8971E8" />
            <stop offset="100%" stopColor="#C394EF" />
          </linearGradient>
        </defs>
        {/* The outstanding track: pale lavender when settlement data
            exists, the neutral muted track when none does (an empty period
            implies neither 0% nor 100%). */}
        <path
          d={`M ${startX} ${startY} A ${SETTLEMENT_R} ${SETTLEMENT_R} 0 0 1 ${SETTLEMENT_CX + SETTLEMENT_R} ${startY}`}
          fill="none"
          stroke={fraction === null ? SETTLEMENT_TRACK_NEUTRAL : SETTLEMENT_TRACK_OUTSTANDING}
          strokeWidth={SETTLEMENT_STROKE}
          strokeLinecap="round"
        />
        {/* The settled portion: 0% renders nothing (no artifact); 100%
            coincides with the track's right end (no gap, no clipping). */}
        {settled && settledPath && (
          <path
            d={settledPath}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth={SETTLEMENT_STROKE}
            strokeLinecap="round"
          />
        )}
      </svg>
      {/* The center figure + restrained supporting label, in the WIDE part
          of the semicircle (the lower band near the baseline — at the arc's
          waist the text would collide with the stroke). */}
      <div className="absolute inset-x-0 top-[38%] bottom-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-semibold text-slate-900 tabular-nums leading-none">{centerValue}</span>
        <span className="text-[10px] font-medium text-slate-400 mt-1.5">{centerLabel}</span>
      </div>
    </div>
  )
}

/** Rounds a chart max up to a pleasant axis ceiling. */
function niceCeil(value: number): number {
  if (value <= 10) return 10
  const mag = 10 ** Math.floor(Math.log10(value))
  const scaled = value / mag
  const nice = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10
  return nice * mag
}
