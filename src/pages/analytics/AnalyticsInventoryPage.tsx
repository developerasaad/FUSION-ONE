// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — INVENTORY
 *
 * "What stock do I have, what is it worth, and what is becoming a problem?"
 * — the CURRENT stock position: valuation at the authoritative cost
 * semantics, trade-in vs regular composition, brand distribution, ageing
 * from the original acquisition date, the 90+ day problem stock, plus what
 * was acquired during the selected period and the inventory register. All
 * numbers come from the Go analytics inventory endpoint.
 *
 * Loading: the shell (KPI cards, section cards, register chrome) is
 * static UI and renders immediately; only unresolved VALUES skeletonize
 * (KPI slots, plot areas, the brand table's body, register rows).
 */
import { useEffect } from 'react'
import {
  Smartphone,
  Package,
  RefreshCcw,
  AlertTriangle,
  CalendarClock,
  Layers,
  ArrowDownToLine,
} from 'lucide-react'
import { useAnalyticsWorkspace } from '@/features/analytics/workspace'
import { useAnalyticsInventory, useAnalyticsInventoryRegister } from '@/features/analytics/api'
import type { InventoryRegisterItem } from '@/features/analytics/api'
import { KpiCard, SectionCard, StatTile, AnalyticsError } from '@/components/analytics/KpiCard'
import { DonutChart, AgeingBars, SERIES } from '@/components/analytics/charts'
import { money, count, days } from '@/components/analytics/format'
import { DataTable, CellLines, type DataTableColumn } from '@/components/ui/tables'
import { Skeleton, SkeletonGroup } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'

type InventoryRegisterRow = InventoryRegisterItem

export default function AnalyticsInventoryPage() {
  const ws = useAnalyticsWorkspace()
  const { period, fy, setFYEcho } = ws
  const query = useAnalyticsInventory(fy, period)
  const data = query.data
  // The register is the separate paginated read (REARCH-3): bounded keyset
  // pages, server-ordered (age desc, brand asc) — it loads independently
  // and never blocks the summary.
  const registerQuery = useAnalyticsInventoryRegister(fy, period)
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

  const valuation = data?.valuation
  const composition = data?.composition
  const ageing = data?.ageing
  const brands = data?.brands ?? []
  const acquiredInPeriod = data?.acquiredInPeriod ?? 0
  const acquiredCost = data?.acquiredCost ?? 0

  const columns: Array<DataTableColumn<InventoryRegisterRow>> = [
    {
      id: 'device',
      header: 'Device',
      width: 'w-[26%]',
      render: (r) => <CellLines primary={`${r.brand} ${r.model}`} secondary={r.imei} />,
      mobile: 'identity',
    },
    {
      id: 'source',
      header: 'Source',
      width: 'w-[11%]',
      render: (r) => (
        <span
          className={cn(
            'inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border leading-4',
            r.source === 'trade_in'
              ? 'bg-sky-50 text-sky-700 border-sky-200'
              : 'bg-indigo-50 text-indigo-700 border-indigo-200',
          )}
        >
          {r.source === 'trade_in' ? 'Trade-In' : 'Purchase'}
        </span>
      ),
      mobile: 'meta',
    },
    {
      id: 'acquired',
      header: 'Acquired',
      width: 'w-[14%]',
      render: (r) => <span className="text-xs text-slate-500 tabular-nums">{r.acquired}</span>,
      mobile: 'secondary',
    },
    {
      id: 'age',
      header: 'Age',
      align: 'right',
      width: 'w-[11%]',
      render: (r) => (
        <span className={cn('text-xs tabular-nums', r.ageDays >= 90 ? 'text-rose-600 font-semibold' : r.ageDays >= 60 ? 'text-amber-600' : 'text-slate-500')}>
          {days(r.ageDays)}
        </span>
      ),
      mobile: 'meta',
    },
    {
      id: 'cost',
      header: 'Cost',
      align: 'right',
      width: 'w-[14%]',
      render: (r) => <span className="text-xs text-slate-900 tabular-nums">{money(r.cost)}</span>,
      mobile: 'amount',
      mobileLabel: 'Cost',
    },
    {
      id: 'selling',
      header: 'Selling Price',
      align: 'right',
      width: 'w-[14%]',
      render: (r) => <span className="text-xs text-slate-500 tabular-nums">{money(r.selling)}</span>,
      mobile: 'amount',
      mobileLabel: 'Listed',
    },
    {
      id: 'margin',
      header: 'Potential Margin',
      align: 'right',
      width: 'w-[14%]',
      render: (r) => (
        <span className={cn('text-xs tabular-nums', r.selling - r.cost >= 0 ? 'text-emerald-600' : 'text-rose-600')}>
          {money(r.selling - r.cost)}
        </span>
      ),
    },
  ]

  return (
    <div className="space-y-5">
      {/* ── KPIs (current stock position) ───────────────────────────────────
              Real cards from the first frame; only the value slots
              skeletonize while the dataset pends. */}
      <SkeletonGroup active={datasetPending} className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiCard label="Total Stock Items" value={valuation?.units ?? 0} loading={valuesPending} valueFormat="count" icon={Smartphone} iconBg="bg-indigo-50 text-indigo-500" caption="units in stock, now" />
        <KpiCard label="Inventory Value" value={valuation?.costValue ?? 0} loading={valuesPending} icon={Package} iconBg="bg-indigo-50 text-indigo-500" caption="at cost, now" secondary={valuation?.sellingValue ?? 0} secondaryLabel="At listed price" />
        <KpiCard label="Trade-In Stock" value={composition?.tradeInValue ?? 0} loading={valuesPending} icon={RefreshCcw} iconBg="bg-sky-50 text-sky-500" caption={`${count(composition?.tradeInUnits ?? 0)} units, now`} />
        <KpiCard label="90+ Day Stock" value={ageing?.aged90Plus.value ?? 0} loading={valuesPending} icon={AlertTriangle} iconBg="bg-rose-50 text-rose-500" caption={`${count(ageing?.aged90Plus.count ?? 0)} units aging, now`} />
        <KpiCard label="Average Stock Age" value={ageing?.averageAgeDays ?? 0} loading={valuesPending} valueFormat="days" icon={CalendarClock} iconBg="bg-amber-50 text-amber-500" caption={`oldest: ${days(ageing?.oldestAgeDays ?? 0)}`} />
      </SkeletonGroup>

      {/* ── Composition + ageing ─────────────────────────────────────────────
              Real cards; the plot areas hold skeletons in the charts'
              real heights (Donut row = 140px; the ageing bars ≈ 180px). */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <SectionCard title="Stock Composition" icon={Layers} meta="current stock at cost">
          {datasetPending ? (
            <SkeletonGroup active className="w-full">
              <Skeleton className="w-full h-[140px] rounded-lg" />
            </SkeletonGroup>
          ) : (
            <DonutChart
              segments={[
                { label: 'Regular (purchased)', value: composition?.regularValue ?? 0, color: SERIES.regular },
                { label: 'Trade-in received', value: composition?.tradeInValue ?? 0, color: SERIES.tradeIn },
              ]}
              centerLabel="Total stock value"
              centerValue={money(valuation?.costValue ?? 0)}
              ariaLabel="Stock composition between regular and trade-in inventory"
              emptyMessage="No items in stock for this financial year."
            />
          )}
        </SectionCard>
        <SectionCard title="Stock Ageing" meta="current stock by acquisition age">
          {datasetPending ? (
            <SkeletonGroup active className="w-full">
              <Skeleton className="w-full h-[180px] rounded-lg" />
            </SkeletonGroup>
          ) : (
            <AgeingBars
              buckets={(ageing?.buckets ?? []).map((b) => ({ label: b.label, count: b.count, amount: b.amount }))}
              ariaLabel="Inventory ageing buckets"
              color={SERIES.regular}
              emptyMessage="No items in stock for this financial year."
            />
          )}
        </SectionCard>
      </div>

      {/* ── Brand distribution + acquisitions in period ─────────────────────
              Real cards. The brand table keeps its REAL shell (thead) with
              skeleton body rows while the dataset pends; the StatTile
              value/caption lines skeletonize (labels stay real). */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-3">
        <SectionCard title="Brand Distribution" meta="current stock" className="lg:col-span-3">
          {datasetPending ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[420px]">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">Brand</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Units</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Cost Value</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Listed Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {/* Quiet rows: a bar only in the identity column and the
                      last value column — the middle cells stay reserved
                      blank space (the real thead keeps the structure). */}
                  {[...Array(3)].map((_, i) => (
                    <tr key={i}>
                      <td className="px-3 py-2.5"><Skeleton className="h-3 w-20" /></td>
                      <td className="px-3 py-2.5" />
                      <td className="px-3 py-2.5" />
                      <td className="px-3 py-2.5 text-right"><Skeleton className="h-3 w-16" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : brands.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">No items in stock for this financial year.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[420px]">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">Brand</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Units</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Cost Value</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Listed Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {brands.map((b) => (
                    <tr key={b.brand} className="hover:bg-slate-50/60 transition-colors">
                      <td className="px-3 py-2.5 text-xs font-medium text-slate-900">{b.brand}</td>
                      <td className="px-3 py-2.5 text-xs text-slate-600 tabular-nums text-right">{count(b.count)}</td>
                      <td className="px-3 py-2.5 text-xs text-slate-900 tabular-nums text-right">{money(b.costValue)}</td>
                      <td className="px-3 py-2.5 text-xs text-slate-500 tabular-nums text-right">{money(b.sellingValue)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200">
                    <td className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Total</td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-slate-900 tabular-nums text-right">{count(valuation?.units ?? 0)}</td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-slate-900 tabular-nums text-right">{money(valuation?.costValue ?? 0)}</td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-slate-900 tabular-nums text-right">{money(valuation?.sellingValue ?? 0)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </SectionCard>
        <SectionCard title="Acquisitions" icon={ArrowDownToLine} meta="stock added in period">
          <SkeletonGroup active={datasetPending} className="grid grid-cols-1 gap-2">
            <StatTile label="Units Acquired" value={count(acquiredInPeriod)} loading={valuesPending} caption="new stock in the selected period" />
            <StatTile label="Acquisition Cost" value={money(acquiredCost)} loading={valuesPending} caption="purchase-price total of those units" />
            <StatTile
              label="Aging Trade-In Stock"
              value={money(ageing?.tradeInAged60Plus.value ?? 0)}
              loading={valuesPending}
              caption={`${count(ageing?.tradeInAged60Plus.count ?? 0)} trade-in units 60+ days unsold`}
              valueClassName="text-amber-600"
            />
          </SkeletonGroup>
        </SectionCard>
      </div>

      {/* ── Inventory register ─────────────────────────────────────────────
              Real register chrome; the count meta and the rows wait
              (DataTable's rows-only loading). */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 px-1">
          <Smartphone className="w-3 h-3 text-slate-400 shrink-0" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Inventory Register</span>
          <span className="ml-auto text-[10px] text-slate-400">
            {datasetPending ? (
              <span aria-label="Loading…">—</span>
            ) : (
              <>
                {count(valuation?.units ?? 0)} {(valuation?.units ?? 0) === 1 ? 'unit' : 'units'} in stock · {money(valuation?.costValue ?? 0)}
              </>
            )}
          </span>
        </div>
        <DataTable
          columns={columns}
          rows={register}
          rowKey={(r) => r.id}
          loading={datasetPending || registerQuery.isLoading}
          minWidth="min-w-[900px]"
          emptyMessage="No items in stock for this financial year. Purchases and trade-ins add stock here."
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
