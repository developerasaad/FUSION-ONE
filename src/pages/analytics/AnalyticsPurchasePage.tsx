// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — PURCHASE
 *
 * "Understand supplier purchases, purchase costs, and outstanding amounts."
 *
 * The header (title + description + Export action) and the period selector
 * live in the AnalyticsLayout, exactly like the other tabs. This page adds:
 *
 *   - Three summary cards with the agreed financial semantics:
 *       Purchase Value — the total value of qualifying supplier purchase
 *         bills DATED within the selected period (period-based).
 *       Paid — the amount already paid against those INCLUDED bills
 *         (the current state of those bills — NOT money paid during the
 *         period; that question belongs to the Money tab).
 *       Outstanding — the remaining amount owed against those bills.
 *     Purchase Value reconciles with Paid + Outstanding for the included
 *     bills (paid + due = total per bill, maintained transactionally).
 *
 *   - One compact purchase-value trend chart (monthly buckets for a full
 *     financial year, daily buckets for shorter periods) over the SAME
 *     qualifying-purchase rules — active, REAL supplier bills only;
 *     internal trade-in acquisition and recovery records are excluded.
 *
 *   - The Purchase Register: one row per qualifying bill — Purchase Bill
 *     No., Date, Supplier, Items (the actual device names), Total Amount,
 *     Paid, Balance and Status — searchable, sortable and filterable by
 *     supplier and payment status. Selecting a record opens the EXISTING
 *     purchase-detail workflow (/purchases/:id). All numbers come from the
 *     Go analytics purchase endpoint.
 *
 * Loading: the shell (summary cards, trend card, the register and its
 * CONTROLS) is static UI and renders immediately; only unresolved VALUES
 * skeletonize (KPI slots, the plot area, register rows, the register
 * header's counts). The register controls never wait for the dataset —
 * they filter rows, and while it pends there is nothing to filter yet.
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import {
  ShoppingCart,
  CheckCircle2,
  Clock,
  History,
  Package,
} from 'lucide-react'
import { useAnalyticsWorkspace } from '@/features/analytics/workspace'
import { useAnalyticsPurchase, useAnalyticsPurchaseRegister } from '@/features/analytics/api'
import type { PurchaseRegisterItem } from '@/features/analytics/api'
import { useDebouncedValue } from '@/components/list-page/use-debounced-value'
import { Tooltip } from '@/components/ui/Tooltip';
import { KpiCard, SectionCard, AnalyticsError } from '@/components/analytics/KpiCard'
import { TrendChart, SERIES } from '@/components/analytics/charts'
import { money, count } from '@/components/analytics/format'
import { DataTable, TableSearchInput, type DataTableColumn } from '@/components/ui/tables'
import { Select } from '@/components/ui/Select'
import { Skeleton, SkeletonGroup } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'

type RegisterRow = PurchaseRegisterItem

type StatusFilter = '' | 'paid' | 'partial' | 'unpaid'
type SortKey = 'newest' | 'oldest' | 'amount-high' | 'amount-low' | 'balance-high'

const STATE_PILLS: Record<RegisterRow['state'], { label: string; className: string }> = {
  paid: { label: 'Paid', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  partial: { label: 'Partial', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  unpaid: { label: 'Unpaid', className: 'bg-rose-50 text-rose-700 border-rose-200' },
}

export default function AnalyticsPurchasePage() {
  const ws = useAnalyticsWorkspace()
  const { period, isPeriodEmpty, fy, setFYEcho } = ws
  const query = useAnalyticsPurchase(fy, period)
  const data = query.data

  // Register controls (search / supplier / status / sort) — REAL inputs
  // from the first frame; they are static UI, never swapped for placeholders.
  // The working set is evaluated SERVER-SIDE (REARCH-3): the register is
  // the separate paginated read with the interactive params; the response
  // carries the supplier facet list and the filtered working-set totals.
  const [searchQuery, setSearchQuery] = useState('')
  const [supplierFilter, setSupplierFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('')
  const [sortKey, setSortKey] = useState<SortKey>('newest')
  const debouncedSearch = useDebouncedValue(searchQuery, 300)

  // Push the active tab's resolved-FY echo up to the workspace so the
  // layout can label the page + clamp the period resolver — without a
  // prior `/api/financial-years` discovery fetch.
  useEffect(() => {
    if (data?.fy) setFYEcho(data.fy)
  }, [data?.fy, setFYEcho])

  // ── The tab's loading contract (same as Overview) ──
  // datasetPending → value slots / plot area / register rows hold
  // geometry-matched placeholders (one shimmer per surface). The hook is
  // always enabled; the backend resolves the FY (no FY discovery gate).
  const datasetPending = query.isLoading
  const valuesPending = datasetPending

  // The separate paginated register read with the interactive controls.
  const registerQuery = useAnalyticsPurchaseRegister(fy, period, {
    search: debouncedSearch,
    supplier: supplierFilter,
    status: statusFilter,
    sort: sortKey,
  })
  const register = registerQuery.data?.pages.flatMap((p) => p.items) ?? []
  const registerExtras = registerQuery.data?.pages[0]
  const suppliers = registerExtras?.facets.suppliers ?? []
  const workingTotals = registerExtras?.totals
  const filteredActive =
    debouncedSearch.trim() !== '' || supplierFilter !== '' || statusFilter !== ''

  if (query.isError) return <AnalyticsError onRetry={() => void query.refetch()} />

  const metrics = data?.metrics
  const trend = data?.trend ?? []

  const columns: Array<DataTableColumn<RegisterRow>> = [
    {
      id: 'bill',
      header: 'Purchase Bill No.',
      width: 'w-[15%]',
      render: (r) => (
        <Tooltip label="Open the purchase detail">
          <Link
            to={`/purchases/${r.id}`}
            className="text-xs font-medium text-indigo-600 hover:text-indigo-800 transition-colors tabular-nums"
          >
            {r.billNumber}
          </Link>
        </Tooltip>
      ),
      mobile: 'identity',
    },
    {
      id: 'date',
      header: 'Date',
      width: 'w-[9%]',
      render: (r) => <span className="text-xs text-slate-500 tabular-nums">{r.date}</span>,
      mobile: 'meta',
    },
    {
      id: 'supplier',
      header: 'Supplier',
      width: 'w-[16%]',
      render: (r) => <span className="text-xs font-medium text-slate-700">{r.supplier}</span>,
      mobile: 'secondary',
    },
    {
      id: 'items',
      header: 'Items',
      width: 'w-[26%]',
      render: (r) => (
        <Tooltip label={r.itemName} whenTruncated>
          <span className="text-xs text-slate-700 leading-snug block truncate">
            {r.itemName}
          </span>
        </Tooltip>
      ),
      mobile: 'secondary',
    },
    {
      id: 'total',
      header: 'Total Amount',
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
      width: 'w-[11%]',
      render: (r) => <span className="text-xs text-emerald-700 tabular-nums">{money(r.paid)}</span>,
      mobile: 'amount',
      mobileLabel: 'Paid',
    },
    {
      id: 'balance',
      header: 'Balance',
      align: 'right',
      width: 'w-[11%]',
      render: (r) => (
        <span className={cn('text-xs tabular-nums', r.balance > 0 ? 'text-rose-600 font-semibold' : 'text-slate-400')}>
          {money(r.balance)}
        </span>
      ),
      mobile: 'amount',
      mobileLabel: 'Balance',
    },
    {
      id: 'state',
      header: 'Status',
      align: 'center',
      width: 'w-[9%]',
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

  const registerTotal = workingTotals?.total ?? 0
  const registerPaid = workingTotals?.paid ?? 0
  const registerBalance = workingTotals?.balance ?? 0

  return (
    <div className="space-y-5">
      {isPeriodEmpty && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-[11px] text-amber-800">
          The selected period has no dates inside this financial year — switch the period or the financial year.
        </div>
      )}

      {/* ── Summary cards ─────────────────────────────────────────────────── */}
      <SkeletonGroup active={datasetPending} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <KpiCard
          label="Purchase Value"
          value={metrics?.totalPurchases ?? 0}
          loading={valuesPending}
          icon={ShoppingCart}
          iconBg="bg-violet-50 text-violet-500"
          caption="supplier bills dated in period"
          secondary={metrics?.billCount ?? 0}
          secondaryLabel="bills"
          secondaryFormat="count"
        />
        <KpiCard
          label="Paid"
          value={metrics?.paidPurchases ?? 0}
          loading={valuesPending}
          icon={CheckCircle2}
          iconBg="bg-emerald-50 text-emerald-500"
          caption="already paid on these bills"
        />
        <KpiCard
          label="Outstanding"
          value={metrics?.outstandingPurchases ?? 0}
          loading={valuesPending}
          icon={Clock}
          iconBg="bg-amber-50 text-amber-500"
          caption="still owed on these bills"
        />
      </SkeletonGroup>

      {/* ── The ONE purchase trend ────────────────────────────────────────── */}
      <SectionCard
        title="Purchase Trend"
        icon={History}
        meta={trend.length > 12 ? 'by day, in period' : 'by month, in period'}
        className="lg:col-span-3"
      >
        {datasetPending ? (
          <SkeletonGroup active className="w-full">
            <Skeleton className="w-full aspect-[640/220] rounded-lg" />
          </SkeletonGroup>
        ) : (
          <TrendChart
            points={trend.map((t) => t.label)}
            series={[{ key: 'purchases', label: 'Purchases', color: SERIES.purchases, values: trend.map((t) => t.value) }]}
            ariaLabel="Qualifying purchase value over time"
            emptyMessage="No qualifying supplier purchases in this period."
          />
        )}
      </SectionCard>

      {/* ── Purchase Register ─────────────────────────────────────────────── */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 px-1">
          <Package className="w-3 h-3 text-slate-400 shrink-0" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Purchase Register</span>
          <span className="ml-auto text-[10px] text-slate-400">
            {datasetPending ? (
              <span aria-label="Loading…">—</span>
            ) : (
              <>
                {count(workingTotals?.count ?? 0)} {(workingTotals?.count ?? 0) === 1 ? 'bill' : 'bills'} · {money(registerTotal)}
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
          minWidth="min-w-[900px]"
          emptyMessage={
            filteredActive
              ? 'No bills match the current search and filters.'
              : 'No qualifying supplier purchase bills in this period. Record a purchase to see it here.'
          }
          toolbar={
            <div className="flex flex-wrap items-center gap-2">
              <TableSearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Search bill no., supplier or item…"
              />
              <Select
                size="sm"
                value={supplierFilter}
                onChange={setSupplierFilter}
                placeholder="All suppliers"
                options={[
                  { value: '', label: 'All suppliers' },
                  ...suppliers.map((s) => ({ value: s, label: s })),
                ]}
                className="w-40"
              />
              <Select
                size="sm"
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as StatusFilter)}
                placeholder="All statuses"
                options={[
                  { value: '', label: 'All statuses' },
                  { value: 'paid', label: 'Paid' },
                  { value: 'partial', label: 'Partial' },
                  { value: 'unpaid', label: 'Unpaid' },
                ]}
                className="w-32"
              />
              <Select
                size="sm"
                value={sortKey}
                onChange={(v) => setSortKey(v as SortKey)}
                options={[
                  { value: 'newest', label: 'Newest first' },
                  { value: 'oldest', label: 'Oldest first' },
                  { value: 'amount-high', label: 'Largest amount' },
                  { value: 'amount-low', label: 'Smallest amount' },
                  { value: 'balance-high', label: 'Largest balance' },
                ]}
                className="w-36"
              />
              {registerQuery.isFetching && !registerQuery.isLoading ? (
                <span className="text-[10px] text-slate-400" role="status">Updating…</span>
              ) : null}
            </div>
          }
          footer={
            <div className="px-4 py-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Cancelled bills and internal trade-in acquisition and recovery bills are excluded (
                {count(metrics?.virtualBillCount ?? 0)} internal acquisition{' '}
                {(metrics?.virtualBillCount ?? 0) === 1 ? 'record' : 'records'} in this period).
              </span>
              <span className="tabular-nums">
                Total {money(registerTotal)} · Paid {money(registerPaid)} · Balance {money(registerBalance)}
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
