// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Dashboard — a compact, fast, financially accurate operational
 * overview of the mobile-retail business. One shared component tree:
 * header (FY context + limited period selector + quick actions), the
 * four headline cards (summary), the ONE Business Activity graph card,
 * the separate Payment Overview settlement card, the Stock Overview and
 * the bounded Recent Activity preview. Each section loads independently
 * (viewport-gated, cached per selection); the frontend renders
 * backend-authoritative data — it never computes financial figures.
 */
import { useState } from 'react'
import { Link } from 'react-router'
import { PlusCircle, ShoppingCart, Package } from 'lucide-react'
import { Button } from '@/components/ui/Button'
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

const PERIOD_TABS = [
  { value: 'month' as const, label: 'Month to date' },
  { value: 'fy' as const, label: 'FY to date' },
]

export default function DashboardPage() {
  // The explicit historical FY context — null in normal operation, a
  // closed-fy id when the user is browsing history. The backend resolves
  // the open year itself when `fy` is null.
  const { fy, isHistorical } = useHistoricalFY()

  // The limited period intent: month-to-date (default) or FY-to-date in
  // current mode; a historical financial year always resolves to the
  // entire year, so the selector is not offered there. The backend
  // resolves the intent — the frontend never computes boundaries.
  const [period, setPeriod] = useState<DashboardPeriod>('month')

  // The summary section loads immediately; the backend echoes the
  // resolved FY for the label + read-only mode.
  const summaryQuery = useDashboardSummary(fy, period)
  const fyEcho = summaryQuery.data?.fy
  const isReadOnly = isHistorical || (fyEcho?.readOnly ?? false)
  const fyLabel = fyEcho?.label ?? '—'
  const periodLabel = isHistorical ? `Entire FY ${fyLabel}` : period === 'month' ? 'Month to date' : 'FY to date'

  return (
    <PageContainer variant="standard">
      <div className="space-y-5">
        {/* ── header — static chrome from frame 1; actions never disable
            during background refreshes (per-section states only) ───────── */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Overview</h1>
            <p className="text-[11px] text-slate-400 mt-1">
              FY {fyLabel}
              {isReadOnly ? ' · Read only' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {!isHistorical && (
              <SegmentedTabs
                tabs={PERIOD_TABS}
                value={period}
                onChange={setPeriod}
                aria-label="Dashboard period"
              />
            )}
            {isReadOnly ? (
              <>
                <Button disabled size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                  <PlusCircle className="h-3.5 w-3.5" /> New Sale
                </Button>
                <Button disabled size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                  <ShoppingCart className="h-3.5 w-3.5" /> New Purchase
                </Button>
              </>
            ) : (
              <>
                <Link to="/sales/new">
                  <Button size="sm" className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
                    <PlusCircle className="h-3.5 w-3.5" /> New Sale
                  </Button>
                </Link>
                <Link to="/purchases/new">
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                    <ShoppingCart className="h-3.5 w-3.5" /> New Purchase
                  </Button>
                </Link>
                <Link to="/inventory">
                  <Button size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                    <Package className="h-3.5 w-3.5" /> Add Stock
                  </Button>
                </Link>
              </>
            )}
          </div>
        </div>

        {/* ── summary — the four headline cards ───────────────────────── */}
        <SummaryCards query={summaryQuery} periodLabel={periodLabel} />

        {/* ── the main visual row: the ONE graph card (wider) beside the
            separate settlement ring card ─────────────────────────────── */}
        <PageGrid align="stretch">
          <PageGridColumn span={8}>
            <BusinessActivityCard fy={fy} period={period} />
          </PageGridColumn>
          <PageGridColumn span={4}>
            <PaymentOverviewCard fy={fy} period={period} />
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
