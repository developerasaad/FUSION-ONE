// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BusinessActivityCard — the dashboard's ONE graph card. Two internal
 * tabs ("Sales & Purchases" and "Payments") share the same chart area:
 * only one graph is visible at any time, and only the selected view's
 * series are requested and computed. Grouped bars over chronological,
 * zero-filled, backend-computed buckets (daily for month-to-date, monthly
 * for FY-to-date and historical years). Tab switching never touches the
 * Payment Overview card's independent selection.
 */
import { useState } from 'react'
import { BarChart3 } from 'lucide-react'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { TrendChart, SERIES, type TrendSeries } from '@/components/analytics/charts'
import { moneyCompact } from '@/components/analytics/format'
import { useDashboardBusinessActivity, type DashboardPeriod, type BusinessActivityView } from './api'
import { useSectionInView } from './useSectionInView'
import { SectionError, SectionRefreshing, sectionStates } from './SectionState'

const VIEW_TABS = [
  { value: 'business' as const, label: 'Sales & Purchases' },
  { value: 'payments' as const, label: 'Payments' },
]

const SERIES_COLORS: Record<string, string> = {
  sales: SERIES.sales,
  purchases: SERIES.purchases,
  received: SERIES.moneyIn,
  paid_out: SERIES.moneyOut,
}

export function BusinessActivityCard({ fy, period }: { fy: string | null; period: DashboardPeriod }) {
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
    color: SERIES_COLORS[s.key] ?? SERIES.sales,
    values: s.values,
  }))

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 h-full">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <BarChart3 className="w-3 h-3 text-slate-400" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Business Activity</span>
        </div>
        <div className="flex items-center gap-3">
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
      ) : data.series.every((s) => s.total === 0) ? (
        <div className="flex items-center justify-center py-16 text-center">
          <p className="text-xs text-slate-400 max-w-[280px]">
            No activity in this period yet.
          </p>
        </div>
      ) : (
        <TrendChart
          points={data.points}
          series={chartSeries}
          labelStride={labelStride}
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
                style={{ backgroundColor: SERIES_COLORS[s.key] ?? SERIES.sales }}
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
