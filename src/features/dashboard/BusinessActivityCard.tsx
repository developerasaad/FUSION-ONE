// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BusinessActivityCard — the dashboard's ONE graph card. Two internal
 * tabs ("Sales & Purchases" and "Payments") share the same chart area:
 * only one graph is visible at any time, and only the selected view's
 * series are requested and computed. Grouped bars over chronological,
 * zero-filled, backend-computed buckets (daily for This Month, monthly for
 * Financial Year and historical years). Tab switching never touches the
 * Payment Overview card's independent selection.
 *
 * The empty period keeps the chart's restrained structure — the zero
 * baseline, a subtle grid and the actual elapsed date labels — with
 * contextual wording (never a fabricated bar). For an empty This Month
 * selection a compact "View Financial Year" action switches the page's
 * SHARED period selection (never a second period state); it is not
 * offered when Financial Year is already selected or in historical mode.
 */
import { useState } from 'react'
import { BarChart3 } from 'lucide-react'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/Button'
import { TrendChart, SERIES, type TrendSeries } from '@/components/analytics/charts'
import { moneyCompact } from '@/components/analytics/format'
import { useDashboardBusinessActivity, type DashboardPeriod, type BusinessActivityView } from './api'
import { useSectionInView } from './useSectionInView'
import { SectionError, SectionRefreshing, sectionStates } from './SectionState'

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

/** The contextual zero-activity wording for the active view and period. */
function emptyMessage(view: BusinessActivityView, period: DashboardPeriod): string {
  const when = period === 'month' ? 'this month' : 'this financial year'
  return view === 'business'
    ? `No sales or purchases ${when}.`
    : `No payments recorded ${when}.`
}

export function BusinessActivityCard({
  fy,
  period,
  isHistorical,
  onSwitchPeriod,
}: {
  fy: string | null
  period: DashboardPeriod
  /** Historical mode never offers the period-switch action. */
  isHistorical: boolean
  /** Updates the page's SHARED Dashboard period selection (the "View
   *  Financial Year" action of the empty This Month state). */
  onSwitchPeriod: (period: DashboardPeriod) => void
}) {
  const [view, setView] = useState<BusinessActivityView>('business')
  const [sectionRef, inView] = useSectionInView()
  const query = useDashboardBusinessActivity(fy, period, view, { enabled: inView })
  const states = sectionStates(query, inView)
  const data = query.data

  // Dense daily views thin the displayed axis labels without dropping the
  // underlying buckets (≤ 10 labels for a 31-day month).
  const labelStride = data && data.points.length > 12 ? Math.max(1, Math.ceil(data.points.length / 10)) : 1

  const chartSeries: TrendSeries[] = (data?.series ?? []).map((s) => ({
    key: s.key,
    label: s.label,
    color: SERIES_COLORS[s.key] ?? SERIES.softSales,
    values: s.values,
  }))

  // The empty period is the backend's authoritative series metadata (every
  // series total is zero) — never a client-side aggregation of rows.
  const isEmptyPeriod = !!data && data.series.every((s) => s.total === 0)
  // The compact action appears only for an empty THIS MONTH selection in
  // current mode — not when Financial Year is already selected, not in
  // historical mode (the whole year is already the basis there).
  const showViewFyAction = isEmptyPeriod && period === 'month' && !isHistorical

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 h-full">
      {/* Header: identical contract to the Payment Overview card — title
          left, selector flush right via ml-auto, wrapped-but-right-aligned
          at genuinely narrow widths, zero-footprint refresh indicator. */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <BarChart3 className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-xs font-semibold text-slate-500">Business Activity</span>
        </div>
        <div className="relative ml-auto flex items-center gap-3">
          <SectionRefreshing active={states.refreshing} />
          <SegmentedTabs
            tabs={VIEW_TABS}
            value={view}
            onChange={setView}
            aria-label="Business activity view"
          />
        </div>
      </div>

      {states.error ? (
        <SectionError onRetry={() => query.refetch()} message="Couldn't load the business activity graph." />
      ) : !data ? (
        // Deferred / first-load placeholder: the loaded chart's geometry.
        <div className="skeleton-shimmer h-[268px] rounded-lg bg-slate-100/60" aria-hidden="true" />
      ) : (
        <TrendChart
          points={data.points}
          series={chartSeries}
          labelStride={labelStride}
          structuredEmpty
          emptyMessage={emptyMessage(view, period)}
          emptyAction={
            showViewFyAction ? (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-[11px]"
                onClick={() => onSwitchPeriod('fy')}
              >
                View Financial Year
              </Button>
            ) : undefined
          }
          ariaLabel={
            view === 'business'
              ? 'Sales and purchases per period'
              : 'Payments received and paid out per period'
          }
        />
      )}

      {!!data && data.series.some((s) => s.total > 0) && (
        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
          {data.series.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <span
                className="w-2 h-2 rounded-sm shrink-0"
                style={{ backgroundColor: SERIES_COLORS[s.key] ?? SERIES.softSales }}
              />
              <span>{s.label}</span>
              <span className="font-semibold text-slate-900 tabular-nums">{moneyCompact(s.total)}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
