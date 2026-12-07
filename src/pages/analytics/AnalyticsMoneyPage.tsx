// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — MONEY
 *
 * "Where is money coming from, where is it going, and what remains due?" —
 * payment flows for the period (by month and by the actual supported
 * payment modes), net movement, and the CURRENT balances: receivables with
 * ageing (measured from the endpoint's age reference date), outstanding
 * customers, payables, and the payment register. Flows are the period's
 * payment activity; balances are AS-AT POSITIONS — flows and balances are
 * labelled distinctly, never conflated. All numbers come from the Go
 * analytics money endpoint.
 *
 * Loading: the shell (KPI cards, section cards, register chrome) is
 * static UI and renders immediately; only unresolved VALUES skeletonize
 * (KPI slots, plot areas, the methods table's body, register rows).
 */
import { useEffect } from 'react'
import { Link } from 'react-router'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ArrowLeftRight,
  Wallet,
  Landmark,
  History,
  Users,
} from 'lucide-react'
import { useAnalyticsWorkspace } from '@/features/analytics/workspace'
import { useAnalyticsMoney, useAnalyticsMoneyRegister } from '@/features/analytics/api'
import type { AnalyticsMoneyResponse, MoneyRegisterItem } from '@/features/analytics/api'
import { monthLabel, formatDateLabel } from '@/features/analytics/period'
import { KpiCard, SectionCard, AnalyticsError } from '@/components/analytics/KpiCard'
import { TrendChart, AgeingBars, SERIES } from '@/components/analytics/charts'
import { money, count } from '@/components/analytics/format'
import { DataTable, CellLines, type DataTableColumn } from '@/components/ui/tables'
import { Skeleton, SkeletonGroup } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'

type PaymentRegisterRow = MoneyRegisterItem
type OutstandingCustomerRow = AnalyticsMoneyResponse['outstandingRows'][number]
type OutstandingPurchaseRow = AnalyticsMoneyResponse['outstandingPurchases'][number]

export default function AnalyticsMoneyPage() {
  const ws = useAnalyticsWorkspace()
  const { period, isPeriodEmpty, fy, setFYEcho } = ws
  const query = useAnalyticsMoney(fy, period)
  const data = query.data
  // The register is the separate paginated read (REARCH-3): bounded keyset
  // pages, server-ordered (date desc, register id asc) — it loads
  // independently and never blocks the summary.
  const registerQuery = useAnalyticsMoneyRegister(fy, period)
  const register = registerQuery.data?.pages.flatMap((p) => p.items) ?? []
  // Outstanding payables render oldest-age-first (the server order — age
  // desc — is exactly that).
  const outstandingPurchases = data?.outstandingPurchases ?? []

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

  const flows = data?.flows
  const trend = data?.trend ?? []
  const methods = data?.methods ?? []
  const ageing = data?.ageing ?? []
  const outstandingRows = data?.outstandingRows ?? []
  const receivables = data?.receivables ?? 0
  const payables = data?.payables ?? 0

  const paymentColumns: Array<DataTableColumn<PaymentRegisterRow>> = [
    {
      id: 'date',
      header: 'Date',
      width: 'w-[10%]',
      render: (r) => <span className="text-xs text-slate-500 tabular-nums">{r.date}</span>,
      mobile: 'meta',
    },
    {
      id: 'direction',
      header: 'Direction',
      width: 'w-[10%]',
      render: (r) => (
        <span
          className={cn(
            'inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border leading-4',
            r.direction === 'in'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-rose-50 text-rose-600 border-rose-200',
          )}
        >
          {r.direction === 'in' ? 'In' : 'Out'}
        </span>
      ),
      mobile: 'meta',
    },
    {
      id: 'party',
      header: 'Party',
      width: 'w-[22%]',
      render: (r) => <CellLines primary={r.party} secondary={r.document} />,
      mobile: 'identity',
    },
    {
      id: 'method',
      header: 'Method',
      width: 'w-[16%]',
      render: (r) => <CellLines primary={r.method} secondary={r.account} />,
      mobile: 'secondary',
    },
    {
      id: 'amount',
      header: 'Amount',
      align: 'right',
      width: 'w-[16%]',
      render: (r) => (
        <span className={cn('text-xs font-semibold tabular-nums', r.direction === 'in' ? 'text-emerald-700' : 'text-rose-600')}>
          {r.direction === 'in' ? '+' : '−'}
          {money(r.amount)}
        </span>
      ),
      mobile: 'amount',
      mobileLabel: 'Amount',
    },
  ]

  const outstandingColumns: Array<DataTableColumn<OutstandingCustomerRow>> = [
    {
      id: 'customer',
      header: 'Customer',
      width: 'w-[34%]',
      render: (r) => (
        <Link to={`/parties/${r.partyId}`} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 transition-colors">
          {r.name}
        </Link>
      ),
      mobile: 'identity',
    },
    {
      id: 'invoices',
      header: 'Invoices',
      align: 'right',
      width: 'w-[14%]',
      render: (r) => <span className="text-xs text-slate-500 tabular-nums">{count(r.invoiceCount)}</span>,
    },
    {
      id: 'oldest',
      header: 'Oldest Invoice',
      width: 'w-[22%]',
      render: (r) => (
        <CellLines primary={formatDateLabel(r.oldest)} secondary={`${count(r.ageDays)} ${r.ageDays === 1 ? 'day' : 'days'} old`} />
      ),
      mobile: 'secondary',
    },
    {
      id: 'due',
      header: 'Receivable',
      align: 'right',
      width: 'w-[18%]',
      render: (r) => <span className="text-xs font-semibold text-rose-600 tabular-nums">{money(r.due)}</span>,
      mobile: 'amount',
      mobileLabel: 'Due',
    },
  ]

  const payableColumns: Array<DataTableColumn<OutstandingPurchaseRow>> = [
    {
      id: 'bill',
      header: 'Bill',
      width: 'w-[24%]',
      render: (r) => (
        <Link to={`/purchases/${r.key}`} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 transition-colors tabular-nums">
          {r.billNumber}
        </Link>
      ),
      mobile: 'identity',
    },
    {
      id: 'supplier',
      header: 'Supplier',
      width: 'w-[30%]',
      render: (r) => <span className="text-xs text-slate-700">{r.party}</span>,
      mobile: 'secondary',
    },
    {
      id: 'date',
      header: 'Date',
      width: 'w-[18%]',
      render: (r) => (
        <CellLines primary={r.date} secondary={`${count(r.ageDays)} ${r.ageDays === 1 ? 'day' : 'days'} old`} />
      ),
      mobile: 'meta',
    },
    {
      id: 'due',
      header: 'Payable',
      align: 'right',
      width: 'w-[18%]',
      render: (r) => <span className="text-xs font-semibold text-rose-600 tabular-nums">{money(r.due)}</span>,
      mobile: 'amount',
      mobileLabel: 'Due',
    },
  ]

  const methodTotal = methods.reduce((a, m) => a + m.moneyIn + m.moneyOut, 0)


  return (
    <div className="space-y-5">
      {isPeriodEmpty && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-[11px] text-amber-800">
          The selected period has no dates inside this financial year — switch the period or the financial year.
        </div>
      )}

      {/* ── KPIs ────────────────────────────────────────────────────────────
              Real cards from the first frame; only the value slots
              skeletonize while the dataset pends. */}
      <SkeletonGroup active={datasetPending} className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiCard label="Money In" value={flows?.moneyIn ?? 0} loading={valuesPending} icon={ArrowDownToLine} iconBg="bg-emerald-50 text-emerald-500" caption={`${count(flows?.paymentsInCount ?? 0)} payments in period`} />
        <KpiCard label="Money Out" value={flows?.moneyOut ?? 0} loading={valuesPending} icon={ArrowUpFromLine} iconBg="bg-rose-50 text-rose-500" caption={`${count(flows?.paymentsOutCount ?? 0)} payments in period`} />
        <KpiCard label="Net Movement" value={flows?.netMovement ?? 0} loading={valuesPending} icon={ArrowLeftRight} iconBg="bg-violet-50 text-violet-500" caption="in − out, in period" />
        <KpiCard label="Receivables" value={receivables} loading={valuesPending} icon={Wallet} iconBg="bg-amber-50 text-amber-500" caption="outstanding now, this FY" />
        <KpiCard label="Payables" value={payables} loading={valuesPending} icon={Landmark} iconBg="bg-rose-50 text-rose-500" caption="outstanding now, this FY" />
      </SkeletonGroup>

      {/* ── Flow trend ───────────────────────────────────────────────────────
              Real card; the plot area keeps the chart's exact rendered
              height (TrendChart = aspect 640/220 of the card width). */}
      <SectionCard title="Money Flow" icon={History} meta="in vs out by month, in period">
        {datasetPending ? (
          <SkeletonGroup active className="w-full">
            <Skeleton className="w-full aspect-[640/220] rounded-lg" />
          </SkeletonGroup>
        ) : (
          <TrendChart
            points={trend.map((t) => monthLabel(t.month))}
            series={[
              { key: 'in', label: 'Money In', color: SERIES.moneyIn, values: trend.map((t) => t.paymentsIn) },
              { key: 'out', label: 'Money Out', color: SERIES.moneyOut, values: trend.map((t) => t.paymentsOut) },
            ]}
            ariaLabel="Monthly money in and money out trend"
            emptyMessage="No payments recorded in this period."
          />
        )}
      </SectionCard>

      {/* ── Payment methods + receivables ageing ─────────────────────────────
              Real cards. The methods table keeps its REAL shell (thead)
              with skeleton body rows while the dataset pends; the ageing
              plot area holds a skeleton in the bars' real height. */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <SectionCard title="Payment Methods" meta={`by supported modes, in period`}>
          {datasetPending ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[420px]">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">Mode</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Money In</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Money Out</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Total</th>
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
          ) : methods.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">No payments in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[420px]">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">Mode</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Money In</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Money Out</th>
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {methods.map((m) => (
                    <tr key={m.label} className="hover:bg-slate-50/60 transition-colors">
                      <td className="px-3 py-2.5 text-xs font-medium text-slate-900">{m.label}</td>
                      <td className="px-3 py-2.5 text-xs text-emerald-700 tabular-nums text-right">{m.moneyIn > 0 ? money(m.moneyIn) : '—'}</td>
                      <td className="px-3 py-2.5 text-xs text-rose-600 tabular-nums text-right">{m.moneyOut > 0 ? money(m.moneyOut) : '—'}</td>
                      <td className="px-3 py-2.5 text-xs font-semibold text-slate-900 tabular-nums text-right">{money(m.moneyIn + m.moneyOut)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200">
                    <td className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Total</td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-emerald-700 tabular-nums text-right">{money(flows?.moneyIn ?? 0)}</td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-rose-600 tabular-nums text-right">{money(flows?.moneyOut ?? 0)}</td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-slate-900 tabular-nums text-right">{money(methodTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Receivables Ageing" meta="outstanding invoices by age, now">
          {datasetPending ? (
            <SkeletonGroup active className="w-full">
              <Skeleton className="w-full h-[180px] rounded-lg" />
            </SkeletonGroup>
          ) : (
            <AgeingBars
              buckets={ageing.map((b) => ({ label: b.label, count: b.count, amount: b.amount }))}
              ariaLabel="Receivables ageing buckets"
              color={SERIES.sales}
              emptyMessage="No outstanding receivables — every active invoice is settled."
            />
          )}
        </SectionCard>
      </div>

      {/* ── Outstanding customers ────────────────────────────────────────────
              Real register chrome; the count meta and the rows wait. */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 px-1">
          <Users className="w-3 h-3 text-slate-400 shrink-0" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Outstanding Customers</span>
          <span className="ml-auto text-[10px] text-slate-400">
            {datasetPending ? (
              <span aria-label="Loading…">—</span>
            ) : (
              <>
                {count(outstandingRows.length)} {outstandingRows.length === 1 ? 'customer' : 'customers'} · {money(receivables)}
              </>
            )}
          </span>
        </div>
        <DataTable
          columns={outstandingColumns}
          rows={outstandingRows}
          rowKey={(r) => r.partyId}
          loading={datasetPending}
          emptyMessage="No outstanding receivables in this financial year."
        />
      </div>

      {/* ── Payables ─────────────────────────────────────────────────────────
              Real register chrome; the count meta and the rows wait. */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 px-1">
          <Landmark className="w-3 h-3 text-slate-400 shrink-0" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Payables</span>
          <span className="ml-auto text-[10px] text-slate-400">
            {datasetPending ? (
              <span aria-label="Loading…">—</span>
            ) : (
              <>
                {count(outstandingPurchases.length)} {outstandingPurchases.length === 1 ? 'bill' : 'bills'} · {money(payables)}
              </>
            )}
          </span>
        </div>
        <DataTable
          columns={payableColumns}
          rows={outstandingPurchases}
          rowKey={(r) => r.key}
          loading={datasetPending}
          emptyMessage="No outstanding payables in this financial year."
        />
      </div>

      {/* ── Payment register ─────────────────────────────────────────────────
              Real register chrome; the count meta and the rows wait. */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 px-1">
          <History className="w-3 h-3 text-slate-400 shrink-0" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Payment Register</span>
          <span className="ml-auto text-[10px] text-slate-400">
            {datasetPending ? (
              <span aria-label="Loading…">—</span>
            ) : (
              <>
                {count((flows?.paymentsInCount ?? 0) + (flows?.paymentsOutCount ?? 0))}{' '}
                {(flows?.paymentsInCount ?? 0) + (flows?.paymentsOutCount ?? 0) === 1 ? 'payment' : 'payments'} · In {money(flows?.moneyIn ?? 0)} · Out {money(flows?.moneyOut ?? 0)}
              </>
            )}
          </span>
        </div>
        <DataTable
          columns={paymentColumns}
          rows={register}
          rowKey={(r) => r.id}
          loading={datasetPending || registerQuery.isLoading}
          minWidth="min-w-[760px]"
          emptyMessage="No payments in this period. Payments recorded from invoices appear here."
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
