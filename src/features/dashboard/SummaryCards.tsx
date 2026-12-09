// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SummaryCards — the four headline metric cards of the dashboard's
 * Summary section: Sales and Purchases (the selected period's total with
 * clearly separated phone-count and today's-amount rows in current mode)
 * and the Receivables / Payables outstanding positions (current cross-FY
 * position in current mode; the frozen closing record in historical mode).
 * All figures are backend-authoritative; captions state the position basis.
 *
 * The secondary information is deliberately separated: the phone count is
 * the period's actual device count (labelled per card — phones sold /
 * phones purchased), and "Today" is the monetary activity on the
 * authoritative business date — never merged into one ambiguous line.
 * Historical mode omits today's row entirely (the closing record carries
 * no business-date activity).
 */
import type { UseQueryResult } from '@tanstack/react-query'
import {
  TrendingUp,
  ShoppingCart,
  ArrowDownToLine,
  ArrowUpFromLine,
} from 'lucide-react'
import { Amount } from '@/components/ui/Amount'
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'
import { SectionError } from './SectionState'
import type { DashboardSummary, DashboardPosition } from './api'

function MetricCard({
  label,
  icon: Icon,
  iconBg,
  primary,
  caption,
  secondary,
  pending,
}: {
  label: string
  icon: React.ElementType
  iconBg: string
  primary: number | null
  caption: string
  secondary?: React.ReactNode
  pending: boolean
}) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-500 leading-none">{label}</span>
        <div className={cn('w-6 h-6 rounded-md flex items-center justify-center shrink-0', iconBg)}>
          <Icon className="w-3 h-3" />
        </div>
      </div>
      <div className="flex flex-col gap-px">
        {pending ? (
          <Skeleton className="h-[26px] w-24" />
        ) : primary === null ? (
          // Data resolved but the figure is unavailable (missing closing
          // evidence) — an explicit placeholder, never a zero substitution.
          <p className="text-xl font-semibold text-slate-400 tabular-nums leading-none py-0.5">—</p>
        ) : (
          <Amount value={primary} size="lg" />
        )}
        <span className="text-[11px] text-slate-500 font-medium">{caption}</span>
      </div>
      {secondary != null && (
        <div className="pt-2 mt-auto border-t border-slate-100">{secondary}</div>
      )}
    </div>
  )
}

/**
 * The activity cards' clearly separated secondary rows: the period's
 * actual device count (with the card's contextual label and correct
 * singular/plural wording) and — in current mode only — today's monetary
 * activity on the authoritative business date.
 */
function ActivitySecondary({
  phonesLabel,
  phones,
  today,
  showTodayRow,
  pending,
}: {
  phonesLabel: string
  phones: number | null
  today: number | null
  /** Whether the current-mode contract carries today's row (drives the
   *  pending skeleton geometry — historical mode never has it). */
  showTodayRow: boolean
  pending: boolean
}) {
  if (pending) {
    return (
      <div className="flex flex-col gap-1.5" aria-busy="true">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-slate-400">{phonesLabel}</span>
          <Skeleton className="h-3.5 w-14" />
        </div>
        {showTodayRow && (
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400">Today</span>
            <Skeleton className="h-3.5 w-16" />
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-slate-500">{phonesLabel}</span>
        <span className="text-xs font-semibold text-slate-800 tabular-nums">
          {phones ?? '—'} {phones === 1 ? 'phone' : 'phones'}
        </span>
      </div>
      {/* Today's monetary activity — the authoritative business date; the
          historical basis omits the row entirely (today is null there). */}
      {today !== null && (
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-slate-500">Today</span>
          <Amount value={today} size="sm" dim={today === 0} />
        </div>
      )}
    </div>
  )
}

/** The position-basis caption of the Receivables / Payables cards. */
function positionCaption(position: DashboardPosition, fyEnd: string | undefined): string {
  switch (position.basis) {
    case 'current':
      return 'Outstanding now · Across financial years'
    case 'closing':
      return `Closing position${fyEnd ? ` · ${fyEnd}` : ''}`
    case 'synthesized':
      return 'Reconstructed closing position'
    default:
      return 'Closing record unavailable'
  }
}

/** The outstanding-document count row of the position cards. The count
 *  includes partially paid documents that retain a positive outstanding
 *  balance — the label says exactly that, never "all unpaid". The second
 *  line states the inclusion so the position cards carry the same two-row
 *  secondary structure as the activity cards (a consistent card height
 *  across the four-card row). */
function PositionDocuments({
  label,
  position,
  pending,
}: {
  label: string
  position: DashboardPosition
  pending: boolean
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-slate-500">{label}</span>
        {pending ? (
          <Skeleton className="h-3.5 w-8" />
        ) : (
          <span className="text-xs font-semibold text-slate-800 tabular-nums">
            {position.documents ?? '—'}
            {position.basis === 'missing' && (
              <span className="text-[10px] font-normal text-slate-400"> — unavailable</span>
            )}
          </span>
        )}
      </div>
      {pending ? (
        <div className="flex items-center justify-between" aria-hidden="true">
          <span className="text-[10px] text-slate-300">Includes partially paid</span>
          <span className="text-[10px] text-slate-300">·</span>
        </div>
      ) : (
        <p className="text-[10px] text-slate-400">Includes partially paid documents</p>
      )}
    </div>
  )
}

function PositionCard({
  label,
  icon: Icon,
  iconBg,
  documentsLabel,
  position,
  fyEnd,
  pending,
}: {
  label: string
  icon: React.ElementType
  iconBg: string
  documentsLabel: string
  position: DashboardPosition
  fyEnd: string | undefined
  pending: boolean
}) {
  return (
    <MetricCard
      label={label}
      icon={Icon}
      iconBg={iconBg}
      primary={position.amount}
      caption={positionCaption(position, fyEnd)}
      pending={pending}
      secondary={<PositionDocuments label={documentsLabel} position={position} pending={pending} />}
    />
  )
}

export function SummaryCards({
  query,
  periodLabel,
  showTodayRow = true,
}: {
  query: UseQueryResult<DashboardSummary>
  /** The activity-period caption ("This Month" / "Financial Year" / the
   *  historical year's whole-FY label). */
  periodLabel: string
  /** Whether the current-mode contract includes today's activity row
   *  (historical mode omits it — also while pending). */
  showTodayRow?: boolean
}) {
  const summary = query.data
  const pending = !summary && !query.isError
  const shimmering = useSkeletonDelay(pending)
  const fyEnd = summary?.fy.end_date

  if (query.isError && !summary) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <SectionError onRetry={() => query.refetch()} message="Couldn't load the summary. Check your connection and try again." />
      </div>
    )
  }

  return (
    <div className={cn('grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3', shimmering && 'skeleton-shimmer')}>
      <MetricCard
        label="Sales"
        icon={TrendingUp}
        iconBg="bg-indigo-50 text-indigo-500"
        primary={summary?.sales.total ?? null}
        caption={periodLabel}
        pending={pending}
        secondary={
          <ActivitySecondary
            phonesLabel="Phones sold"
            phones={summary?.sales.phones ?? null}
            today={summary?.sales.today ?? null}
            showTodayRow={showTodayRow}
            pending={pending}
          />
        }
      />
      <MetricCard
        label="Purchases"
        icon={ShoppingCart}
        iconBg="bg-violet-50 text-violet-500"
        primary={summary?.purchases.total ?? null}
        caption={periodLabel}
        pending={pending}
        secondary={
          <ActivitySecondary
            phonesLabel="Phones purchased"
            phones={summary?.purchases.phones ?? null}
            today={summary?.purchases.today ?? null}
            showTodayRow={showTodayRow}
            pending={pending}
          />
        }
      />
      <PositionCard
        label="Receivables"
        icon={ArrowDownToLine}
        iconBg="bg-emerald-50 text-emerald-500"
        documentsLabel="Outstanding invoices"
        position={summary?.receivables ?? { amount: null, documents: null, basis: 'current' }}
        fyEnd={fyEnd}
        pending={pending}
      />
      <PositionCard
        label="Payables"
        icon={ArrowUpFromLine}
        iconBg="bg-rose-50 text-rose-500"
        documentsLabel="Outstanding bills"
        position={summary?.payables ?? { amount: null, documents: null, basis: 'current' }}
        fyEnd={fyEnd}
        pending={pending}
      />
    </div>
  )
}
