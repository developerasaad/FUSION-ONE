// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Dashboard — a compact, fast, financially accurate operational
 * overview of the mobile-retail business. One shared component tree:
 * header (FY context + resolved range + the limited period selector), the
 * four headline cards (summary), the ONE Business Activity graph card,
 * the separate Payment Overview settlement card, the Stock Overview and
 * the bounded Recent Activity preview. Each section loads independently
 * (viewport-gated, cached per selection); the frontend renders
 * backend-authoritative data — it never computes financial figures.
 *
 * The three business quick-actions (New Sale, New Purchase, Add Stock) live
 * in the GLOBAL application header (OperationalActions) — available from
 * every authenticated page, not duplicated here.
 */
import { useState } from 'react'
import { PageContainer } from '@/components/ui/PageContainer'
import { PageGrid, PageGridColumn } from '@/components/ui/PageGrid'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY'
import { useDashboardSummary, type DashboardPeriod } from '@/features/dashboard/api'
import { SummaryCards } from '@/features/dashboard/SummaryCards'
import { BusinessActivityCard } from '@/features/dashboard/BusinessActivityCard'
import { PaymentOverviewCard } from '@/features/dashboard/PaymentOverviewCard'
import { StockOverviewCard } from '@/features/dashboard/StockOverviewCard'
import { RecentActivityCard } from '@/features/dashboard/RecentActivityCard'
import { sectionStates } from '@/features/dashboard/sectionStates'
import { SectionRefreshing, SectionRefreshFailed } from '@/features/dashboard/SectionState'

const PERIOD_TABS = [
  { value: 'month' as const, label: 'This Month' },
  { value: 'fy' as const, label: 'Financial Year' },
]

/** The user-facing period label of the current selection (historical mode
 *  always reads the entire closed year). */
function periodCaption(period: DashboardPeriod, isHistorical: boolean, fyLabel: string): string {
  if (isHistorical) return `Entire FY ${fyLabel}`
  return period === 'month' ? 'This Month' : 'Financial Year'
}

/** "2027-04-01" → "1 Apr 2027" (display only — the backend owns every
 *  date-range semantic; this formats the range it already resolved). */
function formatRangeDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

export default function DashboardPage() {
  // The explicit historical FY context — null in normal operation, a
  // closed-fy id when the user is browsing history. The backend resolves
  // the open year itself when `fy` is null.
  const { fy, isHistorical } = useHistoricalFY()

  // The limited period intent: the FINANCIAL YEAR is the default in
  // current operational mode; This Month narrows to the current month.
  // Both resolve through the authoritative business date on the backend.
  // A historical financial year always resolves to the entire year, so the
  // selector is not offered there. The user's selection stays stable
  // through loading, invalidation, background refresh and tab switching —
  // the frontend never switches periods based on whether data exists.
  const [period, setPeriod] = useState<DashboardPeriod>('fy')

  // The summary section loads immediately; the backend echoes the resolved
  // FY for the label + read-only mode and the resolved period for the
  // unobtrusive date-range display.
  const summaryQuery = useDashboardSummary(fy, period)
  const summaryStates = sectionStates(summaryQuery, true)
  const fyEcho = summaryQuery.data?.fy
  const isReadOnly = isHistorical || (fyEcho?.readOnly ?? false)
  const fyLabel = fyEcho?.label ?? '—'
  const periodLabel = periodCaption(period, isHistorical, fyLabel)
  // The resolved range from the backend's own period metadata (displayed
  // unobtrusively beside the FY label; never a client-side derivation).
  const resolvedRange = summaryQuery.data?.period
  const rangeText =
    resolvedRange && !isHistorical
      ? `${formatRangeDate(resolvedRange.from)} – ${formatRangeDate(resolvedRange.to)}`
      : null

  return (
    <PageContainer variant="standard">
      <div className="space-y-5">
        {/* ── header — static chrome; actions live in the global header;
            states never disable during background refreshes. The summary's
            refresh indicators share the zero-footprint overlay contract
            (they never reflow the header row). ───────────────────────── */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Overview</h1>
            <p className="text-[11px] text-slate-400 mt-1">
              FY {fyLabel}
              {rangeText ? ` · ${rangeText}` : ''}
              {isReadOnly ? ' · Read only' : ''}
            </p>
          </div>
          <div className="relative ml-auto flex items-center gap-3">
            {summaryStates.refreshFailed && (
              <SectionRefreshFailed onRetry={() => summaryQuery.refetch()} />
            )}
            <SectionRefreshing active={summaryStates.refreshing} />
            {!isHistorical && (
              <SegmentedTabs
                tabs={PERIOD_TABS}
                value={period}
                onChange={setPeriod}
                aria-label="Dashboard period"
              />
            )}
          </div>
        </div>

        {/* ── summary — the four headline cards ───────────────────────── */}
        <SummaryCards
          query={summaryQuery}
          periodLabel={periodLabel}
          showTodayRow={!isHistorical}
          fy={fy}
          isHistorical={isHistorical}
        />

        {/* ── the main visual row: the ONE graph card (wider) beside the
            separate settlement arc card ───────────────────────────────── */}
        <PageGrid align="stretch">
          <PageGridColumn span={8}>
            <BusinessActivityCard fy={fy} period={period} />
          </PageGridColumn>
          <PageGridColumn span={4}>
            <PaymentOverviewCard fy={fy} period={period} periodLabel={periodLabel} />
          </PageGridColumn>
        </PageGrid>

        {/* ── supporting row: stock overview beside the activity preview ── */}
        <PageGrid align="stretch">
          <PageGridColumn span={4}>
            <StockOverviewCard fy={fy} readOnly={isReadOnly} />
          </PageGridColumn>
          <PageGridColumn span={8}>
            <RecentActivityCard fy={fy} />
          </PageGridColumn>
        </PageGrid>
      </div>
    </PageContainer>
  )
}
