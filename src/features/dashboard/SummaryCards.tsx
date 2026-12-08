// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SummaryCards — the four headline metric cards of the dashboard's
 * Summary section: Sales and Purchases (the selected period's total,
 * actual phone counts and today's amount in current mode) and the
 * Receivables / Payables outstanding positions (current cross-FY position
 * in current mode; the frozen closing record in historical mode). All
 * figures are backend-authoritative; captions state the position basis.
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
        <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400 leading-none">
          {label}
        </span>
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
        <span className="text-[10px] text-slate-400 font-medium">{caption}</span>
      </div>
      {secondary != null && (
        <div className="flex items-center justify-between pt-2 mt-auto border-t border-slate-100">
          {secondary}
        </div>
      )}
    </div>
  )
}

/** Compact phone-count chip of one activity card's secondary line. */
function PhonesLine({ phones, today, pending }: { phones: number | null; today: number | null; pending: boolean }) {
  if (pending) {
    return (
      <>
        <span className="text-[10px] text-slate-400">{today === null ? 'Phones sold' : 'Phones · Today'}</span>
        <span className="text-sm font-semibold text-slate-300 tabular-nums" aria-label="Loading…">—</span>
      </>
    )
  }
  return (
    <>
      <span className="text-[10px] text-slate-400">{today === null ? 'Phones sold' : 'Phones · Today'}</span>
      <span className="text-xs font-semibold text-slate-700 tabular-nums flex items-center gap-2">
        <span>{phones ?? '—'} phones</span>
        {today !== null && <Amount value={today} size="sm" dim={today === 0} />}
      </span>
    </>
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

function PositionCard({
  label,
  icon: Icon,
  iconBg,
  position,
  fyEnd,
  pending,
}: {
  label: string
  icon: React.ElementType
  iconBg: string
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
      secondary={
        pending ? (
          <>
            <span className="text-[10px] text-slate-400">Documents</span>
            <span className="text-sm font-semibold text-slate-300 tabular-nums" aria-label="Loading…">—</span>
          </>
        ) : (
          <>
            <span className="text-[10px] text-slate-400">Documents</span>
            <span className="text-xs font-semibold text-slate-700 tabular-nums">
              {position.documents ?? '—'}
              {position.basis === 'missing' && <span className="text-[10px] font-normal text-slate-400"> — unavailable</span>}
            </span>
          </>
        )
      }
    />
  )
}

export function SummaryCards({
  query,
  periodLabel,
}: {
  query: UseQueryResult<DashboardSummary>
  /** The activity-period caption ("Month to date" / "FY to date" / the
   *  historical year's whole-FY label). */
  periodLabel: string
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
    <div className={cn('grid grid-cols-2 lg:grid-cols-4 gap-3', shimmering && 'skeleton-shimmer')}>
      <MetricCard
        label="Sales"
        icon={TrendingUp}
        iconBg="bg-indigo-50 text-indigo-500"
        primary={summary?.sales.total ?? null}
        caption={periodLabel}
        pending={pending}
        secondary={<PhonesLine phones={summary?.sales.phones ?? null} today={summary?.sales.today ?? null} pending={pending} />}
      />
      <MetricCard
        label="Purchases"
        icon={ShoppingCart}
        iconBg="bg-violet-50 text-violet-500"
        primary={summary?.purchases.total ?? null}
        caption={periodLabel}
        pending={pending}
        secondary={<PhonesLine phones={summary?.purchases.phones ?? null} today={summary?.purchases.today ?? null} pending={pending} />}
      />
      <PositionCard
        label="Receivables"
        icon={ArrowDownToLine}
        iconBg="bg-emerald-50 text-emerald-500"
        position={summary?.receivables ?? { amount: null, documents: null, basis: 'current' }}
        fyEnd={fyEnd}
        pending={pending}
      />
      <PositionCard
        label="Payables"
        icon={ArrowUpFromLine}
        iconBg="bg-rose-50 text-rose-500"
        position={summary?.payables ?? { amount: null, documents: null, basis: 'current' }}
        fyEnd={fyEnd}
        pending={pending}
      />
    </div>
  )
}
