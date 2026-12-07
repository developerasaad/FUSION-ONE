// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — OVERVIEW
 *
 * "How is my business doing?" — a restrained executive view: period flows
 * (sales, purchases, payments) beside current positions (receivables,
 * payables, stock value), one business trend, the top products/customers,
 * and the actionable attention feed. All numbers come from the Go analytics
 * overview endpoint — the same truth the server's reports print; the
 * attention feed is the canonical Alerts system (server-prepared groups).
 *
 * Loading: the page shell (cards, titles, register chrome) is static UI
 * and renders immediately — the shared AnalyticsLayout above already
 * carries the real header, tabs and FilterBar. Only unresolved VALUES
 * skeletonize (KPI slots, plot areas, register rows); empty ≠ loading.
 */
import { useEffect } from 'react'
import { Link } from 'react-router'
import {
  TrendingUp,
  ShoppingCart,
  ArrowDownToLine,
  ArrowUpFromLine,
  Wallet,
  Landmark,
  Package,
  RefreshCcw,
  History,
  AlertTriangle,
  AlertCircle,
  Info,
  Bell,
} from 'lucide-react'
import { useAnalyticsWorkspace } from '@/features/analytics/workspace'
import { useAnalyticsOverview } from '@/features/analytics/api'
import { monthLabel } from '@/features/analytics/period'
import { useAlertsGroups } from '@/features/alerts/useAlerts'
import { alertActionRoute, type AlertGroup } from '@/features/alerts/types'
import { KpiCard, SectionCard, AnalyticsError } from '@/components/analytics/KpiCard'
import { TrendChart, BarList, SERIES } from '@/components/analytics/charts'
import { moneyCompact, count } from '@/components/analytics/format'
import { Skeleton, SkeletonGroup } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'

export default function AnalyticsOverviewPage() {
  const ws = useAnalyticsWorkspace()
  const { period, isPeriodEmpty, fy, setFYEcho } = ws
  const query = useAnalyticsOverview(fy, period)
  const data = query.data

  const alertsQuery = useAlertsGroups(true)

  // Push the active tab's resolved-FY echo up to the workspace so the
  // layout can label the page + clamp the period resolver — without a
  // prior `/api/financial-years` discovery fetch.
  useEffect(() => {
    if (data?.fy) setFYEcho(data.fy)
  }, [data?.fy, setFYEcho])

  // ── The tab's loading contract (the shell is static; only values wait) ──
  // The AnalyticsLayout above already renders the real header, tabs and
  // FilterBar — this page adds the real cards immediately too; only the
  // data-backed slots wait (the hook is always enabled; the backend
  // resolves the FY, there is no FY discovery gate).
  const datasetPending = query.isLoading
  const valuesPending = datasetPending

  if (query.isError) return <AnalyticsError onRetry={() => void query.refetch()} />

  const kpis = data?.kpis
  const trend = data?.trend ?? []
  const topProducts = data?.topProducts ?? []
  const topCustomers = data?.topCustomers ?? []
  const emptyPeriodNote = isPeriodEmpty
    ? 'The selected period has no dates inside this financial year — switch the period or the financial year.'
    : null

  return (
    <div className="space-y-5">
      {emptyPeriodNote && <EmptyPeriodNote note={emptyPeriodNote} />}

      {/* ── KPI grid ────────────────────────────────────────────────────
              Real cards from the first frame; only the value slots
              skeletonize while the dataset pends (one shimmer over the
              whole grid — a synchronized band, not per-card bars). */}
      <SkeletonGroup active={datasetPending} className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard label="Sales" value={kpis?.sales ?? 0} loading={valuesPending} icon={TrendingUp} iconBg="bg-indigo-50 text-indigo-500" caption="in period" />
        <KpiCard label="Purchases" value={kpis?.purchases ?? 0} loading={valuesPending} icon={ShoppingCart} iconBg="bg-violet-50 text-violet-500" caption="in period" />
        <KpiCard label="Payments In" value={kpis?.paymentsIn ?? 0} loading={valuesPending} icon={ArrowDownToLine} iconBg="bg-emerald-50 text-emerald-500" caption="in period" />
        <KpiCard label="Payments Out" value={kpis?.paymentsOut ?? 0} loading={valuesPending} icon={ArrowUpFromLine} iconBg="bg-rose-50 text-rose-500" caption="in period" />
        <KpiCard label="Receivables" value={kpis?.receivables ?? 0} loading={valuesPending} icon={Wallet} iconBg="bg-amber-50 text-amber-500" caption="outstanding now" secondary={kpis?.invoiceCount ?? 0} secondaryLabel="Invoices" secondaryFormat="count" />
        <KpiCard label="Payables" value={kpis?.payables ?? 0} loading={valuesPending} icon={Landmark} iconBg="bg-rose-50 text-rose-500" caption="outstanding now" />
        <KpiCard label="Inventory Value" value={kpis?.inventoryValue ?? 0} loading={valuesPending} icon={Package} iconBg="bg-sky-50 text-sky-500" caption="stock at cost, now" />
        <KpiCard label="Trade-In Value" value={kpis?.tradeInValue ?? 0} loading={valuesPending} icon={RefreshCcw} iconBg="bg-sky-50 text-sky-500" caption="credits given in period" />
      </SkeletonGroup>

      {/* ── Business trend ──────────────────────────────────────────────────
              Real card + title; the plot area keeps the chart's exact
              rendered height (TrendChart draws a 640×220 viewBox at w-full
              h-auto — the plot is aspect 640/220 of the card width). */}
      <SectionCard title="Business Trend" icon={History} meta="Sales vs purchases by month">
        {datasetPending ? (
          <SkeletonGroup active className="w-full">
            <Skeleton className="w-full aspect-[640/220] rounded-lg" />
          </SkeletonGroup>
        ) : (
          <TrendChart
            points={trend.map((t) => monthLabel(t.month))}
            series={[
              { key: 'sales', label: 'Sales', color: SERIES.sales, values: trend.map((t) => t.sales) },
              { key: 'purchases', label: 'Purchases', color: SERIES.purchases, values: trend.map((t) => t.purchases) },
            ]}
            ariaLabel="Monthly sales and purchases trend"
            emptyMessage="No sales or purchases in this period yet."
          />
        )}
      </SectionCard>

      {/* ── Top products / customers ────────────────────────────────────
              Real cards; the ranked-list plot areas hold a skeleton in
              the list's real height (4–5 ranked rows with sublabels). */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <SectionCard title="Top Products" meta="by revenue, in period">
          {datasetPending ? (
            <SkeletonGroup active className="w-full">
              <Skeleton className="w-full h-[240px] rounded-lg" />
            </SkeletonGroup>
          ) : (
            <BarList
              items={topProducts.map((p) => ({
                label: `${p.brand} ${p.model}`,
                sublabel: `${count(p.units)} ${p.units === 1 ? 'unit' : 'units'} sold`,
                value: p.revenue,
                valueLabel: moneyCompact(p.revenue),
              }))}
              ariaLabel="Top products by revenue"
              emptyMessage="No products sold in this period."
            />
          )}
        </SectionCard>
        <SectionCard title="Top Customers" meta="by revenue, in period">
          {datasetPending ? (
            <SkeletonGroup active className="w-full">
              <Skeleton className="w-full h-[240px] rounded-lg" />
            </SkeletonGroup>
          ) : (
            <BarList
              items={topCustomers.map((c) => ({
                label: c.name,
                sublabel: `${count(c.invoiceCount)} ${c.invoiceCount === 1 ? 'invoice' : 'invoices'} · ${moneyCompact(c.due)} due`,
                value: c.revenue,
                valueLabel: moneyCompact(c.revenue),
              }))}
              ariaLabel="Top customers by revenue"
              emptyMessage="No customers with sales in this period."
            />
          )}
        </SectionCard>
      </div>

      {/* ── Attention (the canonical alert system) ─────────────────────
              The SAME server-prepared groups the header Alerts panel
              shows — no business calculation happens here. */}
      <AttentionCard groups={alertsQuery.groups} isLoading={alertsQuery.isLoading} />
    </div>
  )
}

/** The attention card — the SAME server-prepared alert groups the header
 * Alerts panel shows (owner-visible only; staff never mount this card). */
function AttentionCard({
  groups,
  isLoading,
  limit = 6,
}: {
  groups: AlertGroup[]
  isLoading?: boolean
  limit?: number
}) {
  const shown = groups.slice(0, limit)
  return (
    <SectionCard
      title="Attention"
      icon={Bell}
      meta={groups.length > 0 ? `${count(groups.length)} ${groups.length === 1 ? 'area' : 'areas'}` : undefined}
    >
      {isLoading ? (
        <p className="text-xs text-slate-400 py-4 text-center">Loading alerts…</p>
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 py-6">
          <div className="w-7 h-7 rounded-full bg-emerald-50 flex items-center justify-center">
            <span className="text-emerald-500 text-sm">✓</span>
          </div>
          <p className="text-[11px] text-slate-400">Nothing needs attention right now.</p>
        </div>
      ) : (
        <div className="divide-y divide-slate-50">
          {shown.map((group) => {
            const route = group.actionType
              ? alertActionRoute({ type: group.actionType, label: '' })
              : null
            return (
              <Link
                key={group.key}
                to={route ?? '#'}
                className="flex items-start gap-2.5 py-2.5 group"
              >
                {group.highestSeverity === 'critical' ? (
                  <AlertCircle className="w-3.5 h-3.5 mt-px shrink-0 text-rose-500" />
                ) : group.highestSeverity === 'warning' ? (
                  <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0 text-amber-500" />
                ) : (
                  <Info className="w-3.5 h-3.5 mt-px shrink-0 text-sky-500" />
                )}
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      'text-[11px] font-semibold leading-none mb-0.5',
                      group.highestSeverity === 'critical'
                        ? 'text-rose-700'
                        : group.highestSeverity === 'warning'
                          ? 'text-amber-700'
                          : 'text-sky-700',
                    )}
                  >
                    {group.title}
                    {group.unreadCount > 0 && (
                      <span className="ml-1.5 inline-block w-1.5 h-1.5 rounded-full bg-indigo-500 align-middle" />
                    )}
                  </p>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    {group.count} {group.count === 1 ? 'item' : 'items'}
                    {group.totalAmount ? ` · ${group.totalAmount}` : ''}
                  </p>
                </div>
                {route && (
                  <span className="text-[10px] font-semibold text-indigo-600 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 mt-0.5">
                    Open →
                  </span>
                )}
              </Link>
            )
          })}
        </div>
      )}
    </SectionCard>
  )
}

function EmptyPeriodNote({ note }: { note: string }) {
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-start gap-2.5">
      <Info className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-px" />
      <p className="text-[11px] text-amber-800 leading-snug">{note}</p>
    </div>
  )
}
