// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * DashboardScreen — the mobile dashboard composition (the mobile mirror
 * of the web target's DashboardPage): the header (the resolved FY context
 * + the resolved range caption + the limited period selector), the four
 * headline cards (summary), the ONE Business Activity graph card, the
 * separate Payment Overview settlement card, the Stock Overview and the
 * bounded Recent Activity preview. Each section loads independently
 * (viewport-gated via the native useSectionInView mechanism); this target
 * renders backend-authoritative data — it never computes financial
 * figures.
 *
 * FY CONTEXT (the seam, wired): the dashboard is an FY-scoped surface —
 * the summary/business-activity/payment-overview/recent-activity reads
 * follow the explicit historical FY context (features/fy/fy-context —
 * null in normal operation, a closed-fy id while the user deliberately
 * browses history from the Financial Year screen); the period selector is
 * therefore always offered, and the user's selection stays stable through
 * loading, invalidation and refresh — the target never switches periods
 * based on whether data exists.
 *
 * FRESHNESS: the pull-to-refresh control invalidates the shared
 * ['analytics'] family (every dashboard section refreshes together with
 * the centralized business-mutation family). No polling.
 */
import { useState } from 'react'
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { ANALYTICS_KEY, type DashboardPeriod } from '@fusion-one/core'
import { FONT, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { SegmentedTabs } from '@/ui/SegmentedTabs'
import { useShellContentInsets } from '@/components/shell'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { notifySectionVisibility } from './use-section-in-view'
import { useDashboardSummary } from './api'
import { SummaryCards } from './SummaryCards'
import { BusinessActivityCard } from './BusinessActivityCard'
import { PaymentOverviewCard } from './PaymentOverviewCard'
import { StockOverviewCard } from './StockOverviewCard'
import { RecentActivityCard } from './RecentActivityCard'

const PERIOD_TABS = [
  { value: 'month' as const, label: 'This Month' },
  { value: 'fy' as const, label: 'Financial Year' },
]

/** The user-facing period label of the current selection. */
function periodCaption(period: DashboardPeriod): string {
  return period === 'month' ? 'This Month' : 'Financial Year'
}

/** "2027-04-01" → "1 Apr 2027" (display only — the backend owns every
 *  date-range semantic; this formats the range it already resolved). */
function formatRangeDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function DashboardScreen() {
  const contentInsets = useShellContentInsets()
  const queryClient = useQueryClient()

  // The limited period intent: the FINANCIAL YEAR is the default; This
  // Month narrows to the current month. Both resolve through the
  // authoritative business date on the backend.
  const [period, setPeriod] = useState<DashboardPeriod>('fy')
  // The explicit historical FY context — null in normal operation (the
  // backend resolves the open year), a closed-fy id while the user
  // deliberately browses history (the Financial Year screen's entry).
  const { fy } = useHistoricalFY()

  // The summary section loads immediately; the backend echoes the resolved
  // FY for the label + the resolved period for the range caption. (The
  // section-state family of the summary renders inside SummaryCards — the
  // shared error band with its ONE Retry.)
  const summaryQuery = useDashboardSummary(fy, period)
  const fyEcho = summaryQuery.data?.fy
  const fyLabel = fyEcho?.label ?? '—'
  const periodLabel = periodCaption(period)
  const resolvedRange = summaryQuery.data?.period
  const rangeText = resolvedRange
    ? `${formatRangeDate(resolvedRange.from)} – ${formatRangeDate(resolvedRange.to)}`
    : null

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: ANALYTICS_KEY })
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: contentInsets.top + SPACE.lg, paddingBottom: contentInsets.bottom + SPACE.xl },
      ]}
      onScroll={notifySectionVisibility}
      onContentSizeChange={notifySectionVisibility}
      scrollEventThrottle={32}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
      }
    >
      {/* The historical-mode banner — the clear persistent indicator on
          this FY-scoped surface (normal operation renders nothing). */}
      <HistoricalFYBanner />
      {/* ── header — static chrome; the quick actions live in the shell's
          Create control (§38–39), never duplicated here. ───────────────── */}
      <View style={styles.headerRow}>
        <View style={styles.headerTextBlock}>
          <Text accessibilityRole="header" style={styles.title}>
            Overview
          </Text>
          <Text style={styles.caption}>
            FY {fyLabel}
            {rangeText != null ? ` · ${rangeText}` : ''}
          </Text>
        </View>
        <SegmentedTabs
          tabs={PERIOD_TABS}
          value={period}
          onChange={setPeriod}
          accessibilityLabel="Dashboard period"
        />
      </View>

      {/* ── summary — the four headline cards ───────────────────────── */}
      <SummaryCards query={summaryQuery} periodLabel={periodLabel} />

      {/* ── the graph card + the separate settlement card + the stock
              overview + the activity preview (independently gated) ────── */}
      <View style={styles.sections}>
        <BusinessActivityCard fy={fy} period={period} />
        <PaymentOverviewCard fy={fy} period={period} periodLabel={periodLabel} />
        <StockOverviewCard fy={fy} />
        <RecentActivityCard fy={fy} />
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  content: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.lg,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
    flexWrap: 'wrap',
  },
  headerTextBlock: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  caption: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  sections: {
    gap: SPACE.lg,
  },
})
