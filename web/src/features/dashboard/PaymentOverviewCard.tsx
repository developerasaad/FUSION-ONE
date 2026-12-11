// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentOverviewCard — the dashboard's ONE settlement card, separate
 * from the Business Activity graph. A refined 180° semicircular settlement
 * arc (the settled portion in a soft violet gradient over a pale lavender
 * outstanding track) with the authoritative amount-based percentage inside
 * it, the concise payable-total + period context under it, the balanced
 * received/paid and outstanding figures, and the readable invoice-state
 * counts. For sales the settled label is "Collected"; for purchases
 * "Settled". Each monetary value appears exactly ONCE (§7.3 — the paid
 * amount previously appeared both in the context line and as the Received
 * figure; the context line now states only the payable total and the
 * period basis it belongs to). It represents actual monetary settlement of
 * the period's invoices — never progress toward an invented target.
 *
 * PERMANENT STRUCTURE (static interface, dynamic data): the header, the
 * semicircle, the monetary-context line, the two-figure row, both dividers,
 * the document-count region and the contextual status slot are ALL
 * permanently mounted. Every state renders inside those regions, so the
 * card's allocated geometry never changes with its data state:
 *
 *   pending (deferred / first load / uncached tab switch)
 *       → neutral semicircle, percentage placeholder, amount/count
 *         placeholders (never zeros), the kind's settled label stays.
 *   empty (backend: no invoices / no purchase bills)
 *       → neutral track, "—" center with the contextual center label,
 *         authoritative zeros for amounts and counts (the response
 *         establishes them), never 0%.
 *   no payment required → neutral track, "—", the existing label,
 *       actual backend amounts and classifications.
 *   populated           → the actual backend percentage, amounts, counts.
 *   unavailable         → neutral track, "—" center, unavailable
 *         placeholders, the truthful historical unavailability notice.
 *   inconsistent        → the recorded amounts + the integrity warning.
 *   error (no data)     → placeholders + the local error and Retry in the
 *         status slot; the semicircle and every region stay allocated.
 *   refresh failed (cached data) → cached values stay presented, the
 *         header states the update failed with its own Retry.
 */
import { useState } from 'react'
import { CreditCard } from 'lucide-react'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { SettlementArc } from '@/components/analytics/charts'
import { Amount } from '@/components/ui/Amount'
import { useDashboardPaymentOverview, type DashboardPeriod, type PaymentOverviewKind } from './api'
import { useSectionInView } from './useSectionInView'
import {
  SectionErrorInline,
  SectionRefreshing,
  SectionRefreshFailed,
  sectionStates,
} from './SectionState'
import { cn } from '@/components/ui/utils'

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

/** The contextual confirmed-empty center label — naming what the period
 *  has none of, never implying an unpaid or a settled business. */
function emptyCenterLabel(kind: PaymentOverviewKind): string {
  return kind === 'sales' ? 'No invoices' : 'No purchase bills'
}

/** The unavailable-value placeholder used in the permanent monetary and
 *  count slots — an explicit em dash, never a fabricated zero. `sm` matches
 *  the loaded Amount(sm) line box (text-sm = 20px) so the slot keeps its
 *  geometry between pending and loaded states; the default matches the
 *  small-text rows. */
function Unavailable({ sm = false }: { sm?: boolean }) {
  return (
    <span className={cn('font-semibold text-slate-400', sm ? 'text-sm' : 'text-xs')}>
      —<span className="sr-only">Unavailable</span>
    </span>
  )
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

  // The arc fraction: ONLY the backend's percentage, mapped to geometry —
  // the frontend never computes the financial ratio. Empty periods,
  // no-payment-required periods and unavailable periods render the
  // neutral track (implying neither 0% nor 100%).
  const fraction =
    data == null ||
    data.state === 'empty' ||
    data.state === 'no_payment_required' ||
    data.paidPercentage === null
      ? null
      : data.paidPercentage / 100

  // The center label is a dynamic element INSIDE the permanent arc region:
  // the kind's settled label while pending and populated, the applicable
  // semantic label for confirmed-empty / no-payment-required / unavailable.
  const centerLabel = !data
    ? settledLabel
    : data.state === 'empty'
      ? emptyCenterLabel(kind)
      : data.state === 'no_payment_required'
        ? 'No payment required'
        : data.state === 'unavailable'
          ? 'Unavailable'
          : settledLabel

  // A request failure keeps the regions; the counts stay explicitly
  // unavailable rather than adopting the backend's zero-value shape.
  const counts = data && data.state !== 'unavailable' ? data.invoiceCounts : null

  // The contextual notice precedence (one line family in the status slot):
  // a missing closing record states unavailability; an amount
  // reconciliation failure is the integrity warning (the approved rose
  // warning styling — § preserve financial-integrity warnings); a
  // reconstructed closing basis and zero-payable counts disclose their
  // context.
  const notice = !data
    ? null
    : data.state === 'unavailable'
      ? 'Historical closing data unavailable — no closing record exists for this financial year.'
      : data.state === 'inconsistent'
        ? 'The recorded amounts do not reconcile — verify the underlying documents.'
        : data.basis === 'synthesized'
          ? 'Reconstructed closing basis'
          : data.invoiceCounts.zeroPayable > 0
            ? `incl. ${data.invoiceCounts.zeroPayable} no-payment-required`
            : null
  // The integrity warning keeps its established rose presentation.
  const noticeIsWarning = data?.state === 'inconsistent'

  // The complete accessible description of the settlement + state.
  const ariaDescription = !data
    ? 'loading'
    : data.state === 'empty'
      ? 'no invoices in this period'
      : data.state === 'no_payment_required'
        ? 'no payment required'
        : data.state === 'unavailable'
          ? 'historical closing data unavailable'
          : `${centerPercentage(data.paidPercentage)} ${settledLabel.toLowerCase()}`

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 h-full">
      {/* Header: the title stays left and the selector stays flush right on
          ONE line (ml-auto absorbs the free space; a wrapped selector remains
          right-aligned on its own line). The refresh indicators overlay the
          gap left of the tabs — they reserve no layout space, so the row
          neither wraps prematurely nor reflows when a refresh starts. */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <CreditCard className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-xs font-semibold text-slate-500">Payment Overview</span>
        </div>
        <div className="relative ml-auto flex items-center gap-3">
          {states.refreshFailed && <SectionRefreshFailed onRetry={() => query.refetch()} />}
          <SectionRefreshing active={states.refreshing} />
          <SegmentedTabs tabs={KIND_TABS} value={kind} onChange={setKind} aria-label="Payment overview selection" />
        </div>
      </div>

      {/* The permanent body: every region below stays allocated in every
          state; only the values inside them are dynamic. */}
      <div className="flex-1 flex flex-col items-center justify-evenly gap-2">
        <SettlementArc
          fraction={fraction}
          centerValue={
            !data || data.state === 'no_payment_required' || data.paidPercentage === null
              ? '—'
              : centerPercentage(data.paidPercentage)
          }
          centerLabel={centerLabel}
          ariaLabel={`Settlement of ${periodLabel}: ${ariaDescription}${
            data?.paidAmount != null ? `, ${data.paidAmount} paid of ${data.totalPayable ?? 0} payable` : ''
          }`}
        />

        {/* The concise context line: the period's PAYABLE TOTAL on the
            selected period basis (§7.3 — paidAmount is stated once, as the
            Received/Paid figure below; the context never repeats it). */}
        <div className="flex items-baseline justify-center gap-1.5 -mt-1 flex-wrap">
          <span className="text-[11px] text-slate-500">Payable</span>
          {data?.totalPayable != null ? (
            <Amount value={data.totalPayable} size="sm" dim={data.totalPayable === 0} />
          ) : (
            <Unavailable sm />
          )}
          <span className="text-[11px] text-slate-500">{periodLabel}</span>
        </div>

        {/* The two primary monetary figures in a balanced row. */}
        <div className="grid grid-cols-2 w-full border-t border-slate-100 pt-3">
          <div className="flex flex-col items-center gap-0.5">
            <span className="text-[10px] font-medium text-slate-400">{receivedLabel}</span>
            {data?.paidAmount != null ? (
              <Amount value={data.paidAmount} size="sm" />
            ) : (
              <Unavailable sm />
            )}
          </div>
          <div className="flex flex-col items-center gap-0.5 border-l border-slate-100">
            <span className="text-[10px] font-medium text-slate-400">Outstanding</span>
            {data?.outstandingAmount != null ? (
              <Amount value={data.outstandingAmount} size="sm" dim={data.outstandingAmount === 0} />
            ) : (
              <Unavailable sm />
            )}
          </div>
        </div>

        {/* The invoice-state counts — readable, balanced blocks (never a
            tiny inline text string). Includes partially paid documents
            that retain a positive balance, and the backend's
            zero-payable classification when such documents exist. */}
        <div className="flex flex-col gap-2 w-full pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-medium text-slate-400">Documents</span>
            {counts ? (
              <span className="text-[10px] text-slate-400">{counts.total} total</span>
            ) : (
              <Unavailable />
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            <CountBlock label="Paid" value={counts ? counts.paid : null} />
            <CountBlock label="Partial" value={counts ? counts.partial : null} />
            <CountBlock label="Unpaid" value={counts ? counts.unpaid : null} />
          </div>
        </div>

        {/* The contextual status slot — permanently allocated, so a
            notice, an error or a disclosure never moves the card or its
            neighbours. Empty in the ordinary states. */}
        <div className="min-h-[30px] w-full flex items-center justify-center">
          {states.error ? (
            <SectionErrorInline onRetry={() => query.refetch()} message="Couldn't load the payment overview." />
          ) : (
            notice && (
              <p className={cn('text-[10px] text-center', noticeIsWarning ? 'text-rose-500' : 'text-slate-400')}>
                {notice}
              </p>
            )
          )}
        </div>
      </div>
    </div>
  )
}

/** One balanced invoice-state count block. null = explicitly unavailable
 *  (never a fabricated zero); 0 renders as an authoritative zero. */
function CountBlock({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="flex flex-col items-center gap-px bg-slate-50 rounded-lg py-1.5">
      <span className="text-[10px] font-medium text-slate-400 leading-none">{label}</span>
      {value === null ? (
        <span className="text-sm font-semibold text-slate-400 leading-tight">—</span>
      ) : (
        <span className="text-sm font-semibold text-slate-700 tabular-nums leading-tight">{value}</span>
      )}
    </div>
  )
}
