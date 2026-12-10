// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BusinessActivityCard — the mobile dashboard's ONE graph card (the mobile
 * mirror of the web target's BusinessActivityCard). Two internal tabs
 * ("Sales & Purchases" and "Payments") share the same chart area: only one
 * graph is visible at any time, and only the selected view's series are
 * requested and computed. Grouped bars over chronological, zero-filled,
 * backend-computed buckets (daily for This Month, monthly for Financial
 * Year), rendered by the native SVG TrendChart in its permanent frame.
 * Tab switching never touches the Payment Overview card's independent
 * selection.
 *
 * PERMANENT STRUCTURE (§47): the card renders its complete anatomy from
 * the first frame — header + tabs, the chart frame (grid, currency-axis
 * region, zero baseline, timeline), the series legend and the authoritative
 * totals footer. Only the bars, the axis values, the timeline labels, the
 * totals and the applicable state indication are dynamic:
 *
 *   deferred/loading — the frame stays mounted; no bars, no axis values,
 *       footer totals as unavailable placeholders (never fabricated zeros).
 *       The authoritative timeline stays visible while switching tabs
 *       within the same resolved FY + period (the timeline identity is
 *       view-independent).
 *   confirmed empty  — the backend's all-zero authoritative series: the
 *       neutral grid + zero-labeled baseline + the REAL elapsed timeline,
 *       no bars, both totals shown as authoritative zeros, the contextual
 *       caption in the plot area.
 *   error (no data)  — the frame stays; an inline error + Retry renders
 *       inside the existing plot region; totals stay unavailable.
 *   refresh failed with cached data — the cached values stay presented and
 *       the status slot states the update failed with its own Retry.
 */
import { useEffect, useRef, useState } from 'react'
import { BarChart3 } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'

import type { BusinessActivityView, DashboardBusinessActivity, DashboardPeriod } from '@fusion-one/core'
import { BORDER, CHART, FONT, RADIUS, SPACE, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { SegmentedTabs } from '@/ui/SegmentedTabs'
import { useSectionInView } from './use-section-in-view'
import {
  SectionError,
  SectionLoadingNotice,
  SectionRefreshing,
  SectionRefreshFailed,
  SectionStatusSlot,
  sectionStates,
} from './SectionState'
import { useDashboardBusinessActivity } from './api'
import { TrendChart, chartMoney, type TrendSeries } from './charts'

const VIEW_TABS = [
  { value: 'business' as const, label: 'Sales & Purchases' },
  { value: 'payments' as const, label: 'Payments' },
]

/** The dashboard's softer presentation register of the series colors (the
 *  saturated Analytics set stays with the Analytics workspace) — the token
 *  chart register. */
const SERIES_COLORS: Record<string, string> = {
  sales: CHART.softSales,
  purchases: CHART.softPurchases,
  received: CHART.moneyIn,
  paid_out: CHART.moneyOut,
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
 *  stays mounted while switching tabs. */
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
  const section = useSectionInView()
  const query = useDashboardBusinessActivity(fy, period, view, { enabled: section.inView })
  const states = sectionStates(query, section.inView)
  const data: DashboardBusinessActivity | undefined = query.data
  const timelineIdentity = timelineKey(fy, period)

  // The last authoritative timeline seen for this FY + period (either
  // tab's response establishes it — the backend resolves the same buckets
  // for both views of one selection).
  const timelineRef = useRef(new Map<string, string[]>())
  useEffect(() => {
    if (data?.points) timelineRef.current.set(timelineIdentity, data.points)
  }, [data, timelineIdentity])
  const points = data?.points ?? timelineRef.current.get(timelineIdentity) ?? null

  // Dense daily timelines thin the displayed axis labels without dropping
  // the underlying buckets (≤ 10 labels for a 31-day month).
  const labelStride = points && points.length > 12 ? Math.max(1, Math.ceil(points.length / 10)) : 1

  // The chart series: static identity per view; per-bucket values exist
  // only once this view's authoritative response arrives.
  const chartSeries: TrendSeries[] = VIEW_SERIES[view].map((s) => {
    const authoritative = data?.series.find((d) => d.key === s.key)
    return {
      key: s.key,
      label: authoritative?.label ?? s.label,
      color: SERIES_COLORS[s.key] ?? CHART.softSales,
      values: authoritative?.values ?? null,
    }
  })
  const totalsKnown = !!data && data.series.length > 0

  return (
    <View ref={section.ref} style={styles.card}>
      {/* Header: title left, the view tabs right; the section-state
          indications render in the card's reserved status slot below. */}
      <View style={styles.header}>
        <View style={styles.headerTitle}>
          <BarChart3 size={14} color={TEXT_SECONDARY} />
          <Text style={styles.headerText}>Business Activity</Text>
        </View>
        <SegmentedTabs
          tabs={VIEW_TABS}
          value={view}
          onChange={setView}
          accessibilityLabel="Business activity view"
        />
      </View>

      {/* The ONE permanent chart frame — populated, empty, pending and
          error states all render through it (identical geometry). */}
      <TrendChart
        points={points}
        series={chartSeries}
        labelStride={labelStride}
        emptyMessage={emptyMessage(view, period)}
        overlay={
          states.error ? (
            <SectionError onRetry={() => void query.refetch()} message="Couldn't load the business activity graph." />
          ) : states.loading ? (
            <SectionLoadingNotice />
          ) : undefined
        }
        accessibilityLabel={
          view === 'business'
            ? 'Sales and purchases per period'
            : 'Payments received and paid out per period'
        }
      />

      {/* The permanent series-totals footer: authoritative totals when
          resolved (zeros for a confirmed empty period), explicit
          unavailable placeholders while pending — never fabricated zeros. */}
      <View style={styles.totalsFooter}>
        {chartSeries.map((s) => {
          const authoritative = data?.series.find((d) => d.key === s.key)
          return (
            <View key={s.key} style={styles.totalItem}>
              <Text style={styles.totalLabel}>{s.label}:</Text>
              {totalsKnown && authoritative ? (
                <Text style={styles.totalValue}>{chartMoney(authoritative.total)}</Text>
              ) : (
                <Text style={styles.totalUnavailable}>—</Text>
              )}
            </View>
          )
        })}
      </View>

      {/* The reserved status slot — a refresh, a failed refresh or a quiet
          empty state never reflows the card. */}
      <SectionStatusSlot>
        {states.refreshFailed ? (
          <SectionRefreshFailed onRetry={() => void query.refetch()} />
        ) : (
          <SectionRefreshing active={states.refreshing} />
        )}
      </SectionStatusSlot>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    flexWrap: 'wrap',
  },
  headerTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
  },
  headerText: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  totalsFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.sm,
  },
  totalItem: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: SPACE.xs,
    flexShrink: 1,
  },
  totalLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  totalValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  totalUnavailable: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
})
