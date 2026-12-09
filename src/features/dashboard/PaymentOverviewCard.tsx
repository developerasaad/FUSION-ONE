// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentOverviewCard — the dashboard's ONE settlement card, separate
 * from the Business Activity graph. A refined 180° semicircular settlement
 * arc (the settled portion in a soft violet gradient over a pale lavender
 * outstanding track) with the authoritative amount-based percentage inside
 * it, the concise monetary context under it, the balanced received/paid and
 * outstanding figures, and the readable invoice-state counts. For sales the
 * settled label is "Collected"; for purchases "Settled". It represents
 * actual monetary settlement of the period's invoices — never progress
 * toward an invented target.
 *
 * State matrix (every case renders the stable, compact card geometry —
 * an empty period keeps the neutral semicircle rather than collapsing):
 *   no invoices        → neutral track, "—" center, contextual message
 *   no payable amount  → neutral track, "No payment required"
 *   payable, none paid → 0% (no settled stroke) + outstanding
 *   partially settled  → the actual backend ratio
 *   fully settled      → the complete gradient semicircle
 *   unavailable        → the explicit historical closing notice
 *   inconsistent       → the integrity notice (amounts shown as recorded)
 *   request failure    → per-section error + individual Retry
 *   background refresh → the cached data stays presented
 */
import { useState } from 'react'
import { CreditCard } from 'lucide-react'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { SettlementArc } from '@/components/analytics/charts'
import { Amount } from '@/components/ui/Amount'
import { cn } from '@/components/ui/utils'
import { useDashboardPaymentOverview, type DashboardPeriod, type PaymentOverviewKind } from './api'
import { useSectionInView } from './useSectionInView'
import { SectionError, SectionRefreshing, sectionStates } from './SectionState'

const KIND_TABS = [
  { value: 'sales' as const, label: 'Sales' },
  { value: 'purchases' as const, label: 'Purchases' },
]

/** The percentage shown in the arc center: the backend's authoritative
 *  value (2-decimal), trailing zeros trimmed; "—" when none exists (a zero
 *  denominator never fabricates a percentage). */
function centerPercentage(pct: number | null): string {
  if (pct === null) return '—'
  return `${Number(pct.toFixed(2))}%`
}

/** The contextual empty-period message — never implying an unpaid or a
 *  settled business, and always naming the actual period basis. */
function emptyMessage(kind: PaymentOverviewKind, period: 'month' | 'fy'): string {
  const what = kind === 'sales' ? 'invoices' : 'purchase bills'
  const when = period === 'month' ? 'this month' : 'this financial year'
  return `No ${what} ${when}`
}

export function PaymentOverviewCard({
  fy,
  period,
  periodLabel,
}: {
  fy: string | null
  period: DashboardPeriod
  /** The unobtrusive period basis label ("This Month" / "Financial Year" /
   *  the historical whole-FY label). */
  periodLabel: string
}) {
  const [kind, setKind] = useState<PaymentOverviewKind>('sales')
  const [sectionRef, inView] = useSectionInView()
  const query = useDashboardPaymentOverview(fy, period, kind, { enabled: inView })
  const states = sectionStates(query, inView)
  const data = query.data

  const isSales = kind === 'sales'
  // For sales the settled label is "Collected"; for purchases "Settled".
  const settledLabel = isSales ? 'Collected' : 'Settled'
  // The left monetary figure: money received (sales) / paid out (purchases).
  const receivedLabel = isSales ? 'Received' : 'Paid'

  const isEmpty = data?.state === 'empty'
  // The arc fraction: ONLY the backend's percentage, mapped to geometry —
  // the frontend never computes the financial ratio. Empty periods and
  // no-payment-required periods render the neutral track (implying
  // neither 0% nor 100%).
  const fraction =
    data == null ||
    data.state === 'empty' ||
    data.state === 'no_payment_required' ||
    data.paidPercentage === null
      ? null
      : data.paidPercentage / 100

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 h-full">
      {/* Header: the title stays left and the selector stays flush right on
          ONE line (ml-auto absorbs the free space; a wrapped selector remains
          right-aligned on its own line). The refresh indicator overlays the
          gap left of the tabs — it reserves no layout space, so the row
          neither wraps prematurely nor reflows when a refresh starts. */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <CreditCard className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-xs font-semibold text-slate-500">Payment Overview</span>
        </div>
        <div className="relative ml-auto flex items-center gap-3">
          <SectionRefreshing active={states.refreshing} />
          <SegmentedTabs tabs={KIND_TABS} value={kind} onChange={setKind} aria-label="Payment overview selection" />
        </div>
      </div>

      {states.error ? (
        <SectionError onRetry={() => query.refetch()} message="Couldn't load the payment overview." />
      ) : !data ? (
        <div className="skeleton-shimmer h-[300px] rounded-lg bg-slate-100/60" aria-hidden="true" />
      ) : data.state === 'unavailable' ? (
        <div className="flex flex-col items-center justify-center gap-1.5 py-12 text-center flex-1">
          <p className="text-xs text-slate-500">Historical closing data unavailable</p>
          <p className="text-[10px] text-slate-400 max-w-[260px]">
            No closing record exists for this financial year, so its settlement position cannot be shown.
          </p>
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-evenly gap-2">
          <SettlementArc
            fraction={fraction}
            centerValue={data.state === 'no_payment_required' ? '—' : centerPercentage(data.paidPercentage)}
            centerLabel={data.state === 'no_payment_required' ? 'No payment required' : settledLabel}
            ariaLabel={`Settlement of ${periodLabel}: ${
              data.state === 'no_payment_required'
                ? 'no payment required'
                : `${centerPercentage(data.paidPercentage)} ${settledLabel.toLowerCase()}`
            }${data.paidAmount !== null ? `, ${data.paidAmount} paid of ${data.totalPayable ?? 0} payable` : ''}`}
          />

          {isEmpty ? (
            <p className="text-[11px] text-slate-400 text-center -mt-1">{emptyMessage(kind, period)}</p>
          ) : data.state === 'no_payment_required' ? null : (
            <>
              {/* The concise monetary context: paid of total payable. */}
              <div className="flex items-baseline justify-center gap-1.5 -mt-1 flex-wrap">
                {data.paidAmount !== null && <Amount value={data.paidAmount} size="sm" />}
                {(data.paidAmount !== null || data.totalPayable !== null) && (
                  <span className="text-[11px] text-slate-400">of</span>
                )}
                {data.totalPayable !== null && <Amount value={data.totalPayable} size="sm" dim={data.totalPayable === 0} />}
                <span className="text-[11px] text-slate-500">{periodLabel}</span>
              </div>

              {/* The two primary monetary figures in a balanced row. */}
              <div className="grid grid-cols-2 w-full border-t border-slate-100 pt-3">
                <div className="flex flex-col items-center gap-0.5">
                  <span className="text-[10px] font-medium text-slate-400">{receivedLabel}</span>
                  {data.paidAmount !== null ? (
                    <Amount value={data.paidAmount} size="sm" />
                  ) : (
                    <span className="text-xs text-slate-400">—</span>
                  )}
                </div>
                <div className="flex flex-col items-center gap-0.5 border-l border-slate-100">
                  <span className="text-[10px] font-medium text-slate-400">Outstanding</span>
                  {data.outstandingAmount !== null ? (
                    <Amount value={data.outstandingAmount} size="sm" dim={data.outstandingAmount === 0} />
                  ) : (
                    <span className="text-xs text-slate-400">—</span>
                  )}
                </div>
              </div>
            </>
          )}

          {data.state === 'inconsistent' && (
            <p className="text-[10px] text-rose-500 -mt-1 text-center">
              The recorded amounts do not reconcile — verify the underlying documents.
            </p>
          )}
          {data.basis === 'synthesized' && (
            <p className="text-[10px] text-slate-400 -mt-1 text-center">Reconstructed closing basis</p>
          )}

          {/* The invoice-state counts — readable, balanced blocks (never a
              tiny inline text string). Includes partially paid documents
              that retain a positive balance, and the backend's
              zero-payable classification when such documents exist. */}
          {data.state !== 'empty' && (
            <div className={cn('flex flex-col gap-2 w-full pt-2 border-t border-slate-100')}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-medium text-slate-400">Documents</span>
                <span className="text-[10px] text-slate-400">{data.invoiceCounts.total} total</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <CountBlock label="Paid" value={data.invoiceCounts.paid} />
                <CountBlock label="Partial" value={data.invoiceCounts.partial} />
                <CountBlock label="Unpaid" value={data.invoiceCounts.unpaid} />
              </div>
              {data.invoiceCounts.zeroPayable > 0 && (
                <p className="text-[10px] text-slate-400 text-center">
                  incl. {data.invoiceCounts.zeroPayable} no-payment-required
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** One balanced invoice-state count block. */
function CountBlock({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col items-center gap-px bg-slate-50 rounded-lg py-1.5">
      <span className="text-[10px] font-medium text-slate-400 leading-none">{label}</span>
      <span className="text-sm font-semibold text-slate-700 tabular-nums leading-tight">{value}</span>
    </div>
  )
}
