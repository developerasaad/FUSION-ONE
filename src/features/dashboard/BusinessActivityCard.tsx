// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BusinessActivityCard — the dashboard's ONE graph card. Two internal
 * tabs ("Sales & Purchases" and "Payments") share the same chart area:
 * only one graph is visible at any time, and only the selected view's
 * series are requested and computed. Grouped bars over chronological,
 * zero-filled, backend-computed buckets (daily for This Month, monthly
 * for Financial Year and historical years). Tab switching never touches
 * the Payment Overview card's independent selection.
 *
 * PERMANENT STRUCTURE (static interface, dynamic data): the card renders
 * its complete anatomy from the first frame — header + tabs, the chart
 * frame (grid, currency-axis region, zero baseline, timeline), the
 * series legend and the authoritative totals footer. Only the bars, the
 * axis VALUES, the timeline labels, the totals and the applicable state
 * indication are dynamic:
 *
 *   deferred/loading — the frame stays mounted; no bars, no axis
 *       values, footer totals as unavailable placeholders (never
 *       fabricated zeros). The authoritative timeline stays visible
 *       while switching tabs within the same resolved FY + period
 *       (the timeline identity is view-independent); an unresolved
 *       FY/period renders an unlabeled axis, never old dates presented
 *       as the new selection.
 *   confirmed empty  — the backend's all-zero authoritative series: the
 *       neutral grid + zero-labeled baseline + the REAL elapsed timeline,
 *       no bars, both totals shown as authoritative zeros, a concise
 *       contextual caption in the plot area. The global period selector
 *       already provides period switching — no duplicate action here.
 *   error (no data)  — the frame stays; an inline error + Retry renders
 *       inside the existing plot region; totals stay unavailable.
 *   refresh failed with cached data — the cached values stay presented
 *       and the header states the update failed with its own Retry.
 */
import { useEffect, useRef, useState } from 'react'
import { BarChart3 } from 'lucide-react'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { TrendChart, SERIES, type TrendSeries } from '@/components/analytics/charts'
import { money } from '@/components/analytics/format'
import {
  useDashboardBusinessActivity,
  type DashboardPeriod,
  type BusinessActivityView,
} from './api'
import { useSectionInView } from './useSectionInView'
import { SectionError, SectionRefreshing, SectionRefreshFailed, sectionStates } from './SectionState'

const VIEW_TABS = [
  { value: 'business' as const, label: 'Sales & Purchases' },
  { value: 'payments' as const, label: 'Payments' },
]

/** The dashboard's softer presentation register of the series colors (the
 *  saturated Analytics set stays with the Analytics workspace). */
const SERIES_COLORS: Record<string, string> = {
  sales: SERIES.softSales,
  purchases: SERIES.softPurchases,
  received: SERIES.moneyIn,
  paid_out: SERIES.moneyOut,
}

/** The static series identity of each view — the legend and the totals
 *  footer keep their structure from the first frame, before any data. */
const VIEW_SERIES: Record<BusinessActivityView, { key: string; label: string }[]> = {
  business: [
    { key: 'sales', label: 'Sales' },
    { key: 'purchases', label: 'Purchases' },
  ],
  payments: [
    { key: 'received', label: 'Received' },
    { key: 'paid_out', label: 'Paid out' },
  ],
}

/** The contextual zero-activity wording for the active view and period. */
function emptyMessage(view: BusinessActivityView, period: DashboardPeriod): string {
  const when = period === 'month' ? 'this month' : 'this financial year'
  return view === 'business'
    ? `No sales or purchases ${when}.`
    : `No payments recorded ${when}.`
}

/** The timeline cache identity: the resolved timeline is a property of the
 *  FY + period selection, NOT of the view — both tabs share it, so it
 *  stays mounted while switching tabs. A different FY or period never
 *  inherits another selection's dates. */
function timelineKey(fy: string | null, period: DashboardPeriod): string {
  return `${fy ?? 'open'}|${period}`
}

export function BusinessActivityCard({
  fy,
  period,
}: {
  fy: string | null
  period: DashboardPeriod
}) {
  const [view, setView] = useState<BusinessActivityView>('business')
  const [sectionRef, inView] = useSectionInView()
  const query = useDashboardBusinessActivity(fy, period, view, { enabled: inView })
  const states = sectionStates(query, inView)
  const data = query.data
  const timelineIdentity = timelineKey(fy, period)

  // The last authoritative timeline seen for this FY + period (either
  // tab's response establishes it — the backend resolves the same
  // bucketIds for both views of one selection).
  const timelineRef = useRef(new Map<string, string[]>())
  useEffect(() => {
    if (data?.points) timelineRef.current.set(timelineIdentity, data.points)
  }, [data, timelineIdentity])
  const points = data?.points ?? timelineRef.current.get(timelineIdentity) ?? null

  // Dense daily timelines thin the displayed axis labels without dropping
  // the underlying buckets (≤ 10 labels for a 31-day month). Derived from
  // the DISPLAYED points — the retained timeline of a same-FY+period tab
  // switch keeps the same label density it arrived with (never a transient
  // all-labels flicker before the response lands).
  const labelStride =
    points && points.length > 12 ? Math.max(1, Math.ceil(points.length / 10)) : 1

  // The chart series: static identity per view; per-bucket values exist
  // only once this view's authoritative response arrives.
  const chartSeries: TrendSeries[] = VIEW_SERIES[view].map((s) => {
    const authoritative = data?.series.find((d) => d.key === s.key)
    return {
      key: s.key,
      label: authoritative?.label ?? s.label,
      color: SERIES_COLORS[s.key] ?? SERIES.softSales,
      values: authoritative?.values ?? null,
    }
  })
  const totalsKnown = !!data && data.series.length > 0

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 h-full">
      {/* Header: identical contract to the Payment Overview card — title
          left, selector flush right via ml-auto, wrapped-but-right-aligned
          at genuinely narrow widths, zero-footprint refresh indicators. */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <BarChart3 className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-xs font-semibold text-slate-500">Business Activity</span>
        </div>
        <div className="relative ml-auto flex items-center gap-3">
          {states.refreshFailed && <SectionRefreshFailed onRetry={() => query.refetch()} />}
          <SectionRefreshing active={states.refreshing} />
          <SegmentedTabs
            tabs={VIEW_TABS}
            value={view}
            onChange={setView}
            aria-label="Business activity view"
          />
        </div>
      </div>

      {/* The ONE permanent chart frame — populated, empty, pending and
          error states all render through it (identical geometry). */}
      <TrendChart
        points={points}
        series={chartSeries}
        labelStride={labelStride}
        structured
        emptyMessage={emptyMessage(view, period)}
        overlay={
          states.error ? (
            <SectionError onRetry={() => query.refetch()} message="Couldn't load the business activity graph." />
          ) : states.loading ? (
            <p className="text-xs text-slate-400">Loading…</p>
          ) : undefined
        }
        ariaLabel={
          view === 'business'
            ? 'Sales and purchases per period'
            : 'Payments received and paid out per period'
        }
      />

      {/* The permanent series-totals footer: authoritative totals when
          resolved (zeros for a confirmed empty period), explicit
          unavailable placeholders while pending — never fabricated zeros. */}
      <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
        {chartSeries.map((s) => {
          const authoritative = data?.series.find((d) => d.key === s.key)
          return (
            <span key={s.key} className="flex items-baseline gap-1 text-[11px] min-w-0">
              <span className="text-slate-500 shrink-0">{s.label}:</span>
              {totalsKnown && authoritative ? (
                <span className="font-semibold text-slate-900 tabular-nums">{money(authoritative.total)}</span>
              ) : (
                <span className="font-semibold text-slate-400">
                  —<span className="sr-only">Unavailable</span>
                </span>
              )}
            </span>
          )
        })}
      </div>
    </div>
  )
}
