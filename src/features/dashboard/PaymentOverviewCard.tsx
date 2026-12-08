// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentOverviewCard — the dashboard's ONE settlement card, separate
 * from the Business Activity graph. A two-segment ring (the settled and
 * outstanding amounts) with the authoritative amount-based percentage in
 * the center, the monetary lines below it, and compact invoice-state
 * counts. For sales the settled label is "Collected"; for purchases
 * "Paid". It represents actual monetary settlement of the period's
 * invoices — never progress toward an invented target.
 */
import { useState } from 'react'
import { CreditCard } from 'lucide-react'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { RingChart, SERIES } from '@/components/analytics/charts'
import { Amount } from '@/components/ui/Amount'
import { useDashboardPaymentOverview, type DashboardPeriod, type PaymentOverviewKind } from './api'
import { useSectionInView } from './useSectionInView'
import { SectionError, SectionRefreshing, sectionStates } from './SectionState'
import { cn } from '@/components/ui/utils'

const KIND_TABS = [
  { value: 'sales' as const, label: 'Sales' },
  { value: 'purchases' as const, label: 'Purchases' },
]

/** The percentage shown in the ring center: the backend's authoritative
 *  value (2-decimal), trailing zeros trimmed; "—" when none exists (a zero
 *  denominator never fabricates a percentage). */
function centerPercentage(pct: number | null): string {
  if (pct === null) return '—'
  return `${Number(pct.toFixed(2))}%`
}

function MoneyLine({ label, value, strong }: { label: string; value: number | null; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[11px] text-slate-500">{label}</span>
      {value === null ? (
        <span className="text-xs text-slate-400">—</span>
      ) : (
        <Amount value={value} size="sm" dim={value === 0 && !strong} />
      )}
    </div>
  )
}

export function PaymentOverviewCard({ fy, period }: { fy: string | null; period: DashboardPeriod }) {
  const [kind, setKind] = useState<PaymentOverviewKind>('sales')
  const [sectionRef, inView] = useSectionInView()
  const query = useDashboardPaymentOverview(fy, period, kind, { enabled: inView })
  const states = sectionStates(query, inView)
  const data = query.data

  const isSales = kind === 'sales'
  const settledLabel = isSales ? 'Collected' : 'Paid'
  const settledColor = isSales ? SERIES.moneyIn : SERIES.sales
  const outstandingColor = SERIES.unpaid

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 h-full">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <CreditCard className="w-3 h-3 text-slate-400" />
          <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Payment Overview</span>
        </div>
        <div className="flex items-center gap-3">
          <SectionRefreshing active={states.refreshing} />
          <SegmentedTabs tabs={KIND_TABS} value={kind} onChange={setKind} aria-label="Payment overview selection" />
        </div>
      </div>

      {states.error ? (
        <SectionError onRetry={() => query.refetch()} message="Couldn't load the payment overview." />
      ) : !data ? (
        <div className="skeleton-shimmer h-[248px] rounded-lg bg-slate-100/60" aria-hidden="true" />
      ) : data.state === 'unavailable' ? (
        <div className="flex flex-col items-center justify-center gap-1.5 py-12 text-center">
          <p className="text-xs text-slate-500">Historical closing data unavailable</p>
          <p className="text-[10px] text-slate-400 max-w-[260px]">
            No closing record exists for this financial year, so its settlement position cannot be shown.
          </p>
        </div>
      ) : data.state === 'empty' ? (
        <div className="flex items-center justify-center py-12 text-center">
          <p className="text-xs text-slate-400 max-w-[280px]">No {isSales ? 'invoices' : 'purchase bills'} in this period.</p>
        </div>
      ) : data.state === 'no_payment_required' ? (
        <div className="flex flex-col items-center justify-center gap-1 py-12 text-center">
          <RingChart
            segments={[
              { label: settledLabel, value: 1, color: settledColor },
              { label: 'Outstanding', value: 0, color: outstandingColor },
            ]}
            centerValue="—"
            centerLabel="No payment required"
            ariaLabel="No payable amount"
          />
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4">
          <RingChart
            segments={[
              { label: settledLabel, value: data.paidAmount ?? 0, color: settledColor },
              { label: 'Outstanding', value: data.outstandingAmount ?? 0, color: outstandingColor },
            ]}
            centerValue={centerPercentage(data.paidPercentage)}
            centerLabel={data.state === 'paid' ? 'Settled' : settledLabel}
            ariaLabel={`Settlement of this period's ${isSales ? 'invoices' : 'purchase bills'}: ${centerPercentage(data.paidPercentage)} settled`}
          />
          <div className="w-full space-y-1.5">
            <MoneyLine label={settledLabel} value={data.paidAmount} strong />
            <MoneyLine label="Outstanding" value={data.outstandingAmount} />
            <MoneyLine label="Total payable" value={data.totalPayable} />
          </div>
          {data.state === 'inconsistent' && (
            <p className="text-[10px] text-rose-500 -mt-1">
              The recorded amounts do not reconcile — verify the underlying documents.
            </p>
          )}
          {data.basis === 'synthesized' && (
            <p className="text-[10px] text-slate-400 -mt-1">Reconstructed closing basis</p>
          )}
        </div>
      )}

      {!!data && (data.state !== 'empty' && data.state !== 'unavailable') && (
        <div className={cn('flex items-center justify-between pt-2 border-t border-slate-100 flex-wrap gap-1')}>
          <span className="text-[10px] text-slate-400 flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-slate-600">{data.invoiceCounts.paid} paid</span>
            <span className="text-slate-200">·</span>
            <span className="font-semibold text-slate-600">{data.invoiceCounts.partial} partial</span>
            <span className="text-slate-200">·</span>
            <span className="font-semibold text-slate-600">{data.invoiceCounts.unpaid} unpaid</span>
            {data.invoiceCounts.zeroPayable > 0 && (
              <span className="text-slate-400">(incl. {data.invoiceCounts.zeroPayable} no-payment-required)</span>
            )}
          </span>
          <span className="text-[10px] text-slate-400">{data.invoiceCounts.total} documents</span>
        </div>
      )}
    </div>
  )
}
