// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — SALES
 *
 * "What am I selling and where is sales performance coming from?" —
 * sales KPIs, the monthly trend, the paid/partial/unpaid split, product
 * and customer leaders, the trade-in sub-section (a meaningful part of
 * sales performance, not a sixth tab), and the business-readable sales
 * register. Cancelled invoices are excluded from every metric (they are
 * annotated at the register footer instead of silently vanishing). All
 * numbers come from the Go analytics sales endpoint.
 *
 * Loading: the shell (KPI cards, section cards, register chrome) is
 * static UI and renders immediately; only unresolved VALUES skeletonize
 * (KPI slots, plot areas, register rows, the register header's counts).
 */
import { useEffect } from 'react'
import { Link } from 'react-router'
import {
  TrendingUp,
  FileText,
  Divide,
  CheckCircle2,
  Clock,
  Crown,
  RefreshCcw,
  Smartphone,
} from 'lucide-react'
import { useAnalyticsWorkspace } from '@/features/analytics/workspace'
import { useAnalyticsSales, useAnalyticsSalesRegister } from '@/features/analytics/api'
import type { SalesRegisterItem } from '@/features/analytics/api'
import { monthLabel } from '@/features/analytics/period'
import { KpiCard, SectionCard, StatTile, AnalyticsError } from '@/components/analytics/KpiCard'
import { Tooltip } from '@/components/ui/Tooltip';
import { TrendChart, DonutChart, BarList, SERIES } from '@/components/analytics/charts'
import { money, moneyCompact, count } from '@/components/analytics/format'
import { DataTable, CellLines, type DataTableColumn } from '@/components/ui/tables'
import { Skeleton, SkeletonGroup } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'

type RegisterRow = SalesRegisterItem

const STATE_PILLS: Record<RegisterRow['state'], { label: string; className: string }> = {
  paid: { label: 'Paid', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  partial: { label: 'Partial', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  unpaid: { label: 'Unpaid', className: 'bg-rose-50 text-rose-700 border-rose-200' },
}

export default function AnalyticsSalesPage() {
  const ws = useAnalyticsWorkspace()
  const { period, isPeriodEmpty, fy, setFYEcho } = ws
  const query = useAnalyticsSales(fy, period)
  const data = query.data
  // The register is the separate paginated read (REARCH-3): bounded keyset
  // pages, server-ordered (date desc, bill desc) — it loads independently
  // and never blocks the summary.
  const registerQuery = useAnalyticsSalesRegister(fy, period)
  const register = registerQuery.data?.pages.flatMap((p) => p.items) ?? []

  // Push the active tab's resolved-FY echo up to the workspace so the
  // layout can label the page + clamp the period resolver — without a
  // prior `/api/financial-years` discovery fetch.
  useEffect(() => {
    if (data?.fy) setFYEcho(data.fy)
  }, [data?.fy, setFYEcho])

  // ── The tab's loading contract (same as Overview) ──
  // datasetPending → value slots / plot areas / register rows hold
  // geometry-matched placeholders (one shimmer per surface). The hook is
  // always enabled; the backend resolves the FY (no FY discovery gate).
  const datasetPending = query.isLoading
  const valuesPending = datasetPending

  if (query.isError) return <AnalyticsError onRetry={() => void query.refetch()} />

  const metrics = data?.metrics
  const trend = data?.trend ?? []
  const states = data?.states ?? []
  const topProducts = data?.topProducts ?? []
  const topCustomers = data?.topCustomers ?? []
  const tradeIns = data?.tradeIns
  const composition = data?.composition

  const columns: Array<DataTableColumn<RegisterRow>> = [
    {
      id: 'date',
      header: 'Date',
      width: 'w-[9%]',
      render: (r) => <span className="text-xs text-slate-500 tabular-nums">{r.date}</span>,
      mobile: 'meta',
    },
    {
      id: 'invoice',
      header: 'Invoice',
      width: 'w-[15%]',
      render: (r) => (
        <Link to={`/sales/${r.id}`} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 transition-colors tabular-nums">
          {r.billNumber}
        </Link>
      ),
      mobile: 'identity',
    },
    {
      id: 'itemName',
      header: 'Item Name',
      width: 'w-[22%]',
      render: (r) => (
        <Tooltip label={r.itemName} whenTruncated>
          <span className="block truncate text-xs text-slate-700 leading-snug">
            {r.itemName}
          </span>
        </Tooltip>
      ),
      mobile: 'secondary',
    },
    {
      id: 'customer',
      header: 'Customer',
      width: 'w-[16%]',
      render: (r) => <CellLines primary={r.customer} secondary={`${count(r.items)} ${r.items === 1 ? 'item' : 'items'}`} />,
      mobile: 'secondary',
    },
    {
      id: 'total',
      header: 'Total',
      align: 'right',
      width: 'w-[12%]',
      render: (r) => <span className="text-xs font-semibold text-slate-900 tabular-nums">{money(r.total)}</span>,
      mobile: 'amount',
      mobileLabel: 'Total',
    },
    {
      id: 'paid',
      header: 'Paid',
      align: 'right',
      width: 'w-[12%]',
      render: (r) => <span className="text-xs text-emerald-700 tabular-nums">{money(r.paid)}</span>,
      mobile: 'amount',
      mobileLabel: 'Paid',
    },
    {
      id: 'due',
      header: 'Due',
      align: 'right',
      width: 'w-[12%]',
      render: (r) => (
        <span className={cn('text-xs tabular-nums', r.due > 0 ? 'text-rose-600 font-semibold' : 'text-slate-400')}>
          {money(r.due)}
        </span>
      ),
      mobile: 'amount',
      mobileLabel: 'Due',
    },
    {
      id: 'state',
      header: 'Status',
      align: 'center',
      width: 'w-[8%]',
      render: (r) => {
        const pill = STATE_PILLS[r.state]
        return (
          <span className={cn('inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border leading-4', pill.className)}>
            {pill.label}
          </span>
        )
      },
      mobile: 'meta',
    },
  ]

  const stateTotal = states.reduce((a, s) => a + s.value, 0)
  return (
    <div className="space-y-5">
      {isPeriodEmpty && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-[11px] text-amber-800">
          The selected period has no dates inside this financial year — switch the period or the financial year.
        </div>
      )}

      {/* ── KPIs ────────────────────────────────────────────────────────────
              Real cards from the first frame; only the value slots
              skeletonize while the dataset pends (one shimmer over the
              whole grid — a synchronized band, not per-card bars). */}
      <SkeletonGroup active={datasetPending} className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <KpiCard label="Total Sales" value={metrics?.totalSales ?? 0} loading={valuesPending} icon={TrendingUp} iconBg="bg-indigo-50 text-indigo-500" caption="in period" />
        <KpiCard label="Invoice Count" value={metrics?.invoiceCount ?? 0} loading={valuesPending} valueFormat="count" icon={FileText} iconBg="bg-indigo-50 text-indigo-500" caption="active invoices" />
        <KpiCard label="Average Invoice" value={metrics?.averageInvoiceValue ?? 0} loading={valuesPending} icon={Divide} iconBg="bg-violet-50 text-violet-500" caption="per invoice" />
        <KpiCard label="Paid Sales" value={metrics?.paidSales ?? 0} loading={valuesPending} icon={CheckCircle2} iconBg="bg-emerald-50 text-emerald-500" caption="received on these invoices" />
        <KpiCard label="Outstanding" value={metrics?.outstandingSales ?? 0} loading={valuesPending} icon={Clock} iconBg="bg-amber-50 text-amber-500" caption="still due on these invoices" />
        <KpiCard label="Highest Sale" value={metrics?.highestSale ?? 0} loading={valuesPending} icon={Crown} iconBg="bg-violet-50 text-violet-500" caption="single invoice, in period" />
      </SkeletonGroup>

      {/* ── Trend + payment-state split ─────────────────────────────────────
              Real cards; the plot areas hold the charts' exact rendered
              heights (TrendChart = aspect 640/220 of the card width; the
              Donut's row = the 140px donut beside its legend). */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-3">
        <SectionCard title="Sales Trend" icon={TrendingUp} meta="by month, in period" className="lg:col-span-3">
          {datasetPending ? (
            <SkeletonGroup active className="w-full">
              <Skeleton className="w-full aspect-[640/220] rounded-lg" />
            </SkeletonGroup>
          ) : (
            <TrendChart
              points={trend.map((t) => monthLabel(t.month))}
              series={[{ key: 'sales', label: 'Sales', color: SERIES.sales, values: trend.map((t) => t.sales) }]}
              ariaLabel="Monthly sales trend"
              emptyMessage="No sales in this period yet."
            />
          )}
        </SectionCard>
        <SectionCard title="Payment State" meta="invoice value split, in period" className="lg:col-span-2">
          {datasetPending ? (
            <SkeletonGroup active className="w-full">
              <Skeleton className="w-full h-[140px] rounded-lg" />
            </SkeletonGroup>
          ) : (
            <DonutChart
              segments={[
                { label: 'Paid', value: states[0]?.value ?? 0, color: SERIES.paid },
                { label: 'Partially paid', value: states[1]?.value ?? 0, color: SERIES.partial },
                { label: 'Unpaid', value: states[2]?.value ?? 0, color: SERIES.unpaid },
              ]}
              centerLabel="Invoiced in period"
              centerValue={money(stateTotal)}
              ariaLabel="Payment state breakdown of sales in the period"
              emptyMessage="No invoices in this period."
            />
          )}
        </SectionCard>
      </div>

      {/* ── Top products / customers ────────────────────────────────────────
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

      {/* ── Trade-in performance (the sales sub-section) ────────────────────
              Real section; the StatTile value/caption lines skeletonize
              while the dataset pends (labels stay real). */}
      <SectionCard title="Trade-In Performance" icon={RefreshCcw} meta="received via sales, in period">
        <SkeletonGroup active={datasetPending} className="grid grid-cols-2 lg:grid-cols-5 gap-2">
          <StatTile label="Devices Received" value={count(tradeIns?.received ?? 0)} loading={valuesPending} caption="trade-ins in period" />
          <StatTile label="Trade-In Value" value={money(tradeIns?.value ?? 0)} loading={valuesPending} caption="credits given" />
          <StatTile label="Sold Since Receipt" value={count(tradeIns?.soldSinceReceipt ?? 0)} loading={valuesPending} caption="of the devices received" valueClassName="text-emerald-600" />
          <StatTile label="Still In Stock" value={count(tradeIns?.stillInStock ?? 0)} loading={valuesPending} caption="of the devices received" />
          <StatTile label="Trade-In Stock Now" value={money(composition?.tradeInValue ?? 0)} loading={valuesPending} caption={`${count(composition?.tradeInUnits ?? 0)} units in stock (all acquisitions)`} />
        </SkeletonGroup>
      </SectionCard>

      {/* ── Sales register ──────────────────────────────────────────────────
              Real register chrome from the first frame; the header's
              count meta and the table's rows are the only parts that
              wait (DataTable's rows-only loading). */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 px-1">
          <Smartphone className="w-3 h-3 text-slate-400 shrink-0" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Sales Register</span>
          <span className="ml-auto text-[10px] text-slate-400">
            {datasetPending ? (
              <span aria-label="Loading…">—</span>
            ) : (
              <>
                {count(metrics?.invoiceCount ?? 0)} {(metrics?.invoiceCount ?? 0) === 1 ? 'invoice' : 'invoices'} · {money(metrics?.totalSales ?? 0)}
              </>
            )}
          </span>
        </div>
        <DataTable
          columns={columns}
          rows={register}
          rowKey={(r) => r.id}
          loading={datasetPending || registerQuery.isLoading}
          skeletonRows={6}
          minWidth="min-w-[860px]"
          emptyMessage="No invoices in this period. Record a sale to see it here."
          footer={
            <div className="px-4 py-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Cancelled invoices are excluded from analytics ({count(metrics?.cancelledCount ?? 0)} in this financial year).
              </span>
              <span className="tabular-nums">
                Total {money(metrics?.totalSales ?? 0)} · Paid {money(metrics?.paidSales ?? 0)} · Due{' '}
                {money(metrics?.outstandingSales ?? 0)}
              </span>
            </div>
          }
        />
        {registerQuery.hasNextPage && (
          <button
            type="button"
            onClick={() => void registerQuery.fetchNextPage()}
            disabled={registerQuery.isFetchingNextPage}
            className="self-start rounded-md border border-slate-200 px-3 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            {registerQuery.isFetchingNextPage ? 'Loading…' : 'Show more'}
          </button>
        )}
      </div>
    </div>
  )
}
