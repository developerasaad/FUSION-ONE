// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SummaryCards — the four headline metric cards of the dashboard's
 * Summary section: Sales and Purchases (the selected period's total with
 * today's-amount row in current mode) and the Receivables / Payables
 * outstanding positions (current cross-FY position in current mode; the
 * frozen closing record in historical mode). All figures are
 * backend-authoritative; captions state the position basis.
 *
 * The period's device counts are NO LONGER presented here (§7.1 — the
 * redundant phone-count rows removed: the registers and the analytics
 * workspace own device counts; the cards keep the monetary activity a
 * glance actually needs). "Today" — the monetary activity on the
 * authoritative business date — stays in current mode only; historical
 * mode omits the row entirely (the closing record carries no
 * business-date activity).
 *
 * PERMANENT STRUCTURE (static interface, dynamic data): the four-card
 * grid and every card region (heading, icon, primary amount slot, caption,
 * secondary rows) stay mounted through deferred, loading, refreshing,
 * empty, historical-unavailable AND first-request-error states — a failed
 * summary request renders ONE shared error indication with a single Retry
 * beside the intact grid (never four duplicate retries, never a grid
 * replaced by a differently sized error card). Only the values inside the
 * permanent slots are dynamic; every placeholder matches the loaded slot's
 * exact geometry.
 *
 * The outstanding positions are period-INDEPENDENT (cross-FY current
 * position, or the FY's closing record), so an activity-period switch
 * inside the SAME financial year keeps the last authoritative position
 * figures visible instead of flashing placeholders — the figures are
 * never retained across a different FY context.
 */
import { useEffect, useRef } from 'react'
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
import { Button } from '@/components/ui/Button'
import type { DashboardSummary, DashboardPosition } from './api'

/** The position fallback while the summary is still pending — the basis
 *  matches the mode the user is browsing, so the caption is truthful
 *  before any data arrives (never "outstanding now" under a closed FY). */
function pendingPosition(historical: boolean): DashboardPosition {
  return { amount: null, documents: null, basis: historical ? 'closing' : 'current' }
}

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
  /** The HISTORICAL CLOSING disclosure only (see positionCaption): null in
   *  normal operation renders no caption node and no reserved region (the
   *  activity cards pass none). */
  caption?: string | null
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
          // The primary amount slot: the skeleton matches the loaded
          // Amount(lg) baseline box exactly — Amount renders mixed font
          // sizes on one baseline (26px whole + 15px decimals/suffix),
          // whose flex line box measures 28.5px; a bare 26px skeleton is
          // 2.5px short and would shift the whole card on arrival.
          <Skeleton className="h-[28.5px] w-24" />
        ) : primary === null ? (
          // Data resolved but the figure is unavailable (missing closing
          // evidence) — an explicit placeholder, never a zero substitution.
          // leading-[28.5px] matches the loaded Amount(lg) baseline box so
          // the primary slot keeps its geometry in the unavailable state.
          <p className="text-[26px] font-semibold text-slate-400 tabular-nums leading-[28.5px]">—</p>
        ) : (
          <Amount value={primary} size="lg" />
        )}
        {caption != null ? (
          <span className="text-[11px] text-slate-500 font-medium">{caption}</span>
        ) : null}
      </div>
      {secondary != null && (
        <div className="pt-2 mt-auto border-t border-slate-100">{secondary}</div>
      )}
    </div>
  )
}

/**
 * The activity cards' secondary row: today's monetary activity on the
 * authoritative business date (§7.1: the period's device-count rows were
 * removed as redundant presentation; the registers and analytics own
 * device counts). The row structure stays allocated in every current-mode
 * state: pending renders the slot skeleton, a failed request renders the
 * explicit unavailable placeholder, loaded renders the value; historical
 * mode has no row at all (the region is omitted, never an empty box).
 */
function ActivitySecondary({
  today,
  showTodayRow,
  pending,
  failed,
}: {
  today: number | null
  /** Whether the current-mode contract carries today's row (historical
   *  mode never has it). */
  showTodayRow: boolean
  pending: boolean
  /** First request failed: the row stays allocated with the unavailable
   *  placeholder (never a fabricated zero, never a missing row). */
  failed: boolean
}) {
  if (!showTodayRow) return null
  const unresolved = pending || failed
  return (
    <div className="flex flex-col gap-1.5" aria-busy={pending || undefined}>
      {/* Today's monetary activity — the authoritative business date. The
          historical basis has no row at all; pending and failed
          current-mode requests keep the row allocated with its
          placeholder. */}
      <div className="flex items-center justify-between">
        <span className={cn('text-[11px]', unresolved ? 'text-slate-400' : 'text-slate-500')}>Today</span>
        {pending ? (
          // h-[20.5px] matches the loaded Amount(sm) baseline box
          // exactly (text-sm mixed with the [11px] suffix on one
          // baseline) — the slot keeps its geometry while pending.
          <Skeleton className="h-[20.5px] w-16" />
        ) : today === null ? (
          // The unavailable placeholder carries the same 20.5px line box
          // as the loaded Amount(sm) row it replaces.
          <span className="text-sm font-semibold text-slate-400 leading-[20.5px] tabular-nums">—</span>
        ) : (
          <Amount value={today} size="sm" dim={today === 0} />
        )}
      </div>
    </div>
  )
}

/** The position-basis disclosure of the Receivables / Payables cards —
 * ONLY the essential historical-closing semantics render (the distinctions
 * that genuinely change what the figure MEANS). Normal operation (basis
 * 'current') prints NO caption at all: the card's own context already
 * states the subject and a permanent "All FYs · Outstanding now" line
 * adds only layout footprint — no caption node and no reserved region
 * exist in the normal case. */
function positionCaption(position: DashboardPosition, fyEnd: string | undefined): string | null {
  switch (position.basis) {
    case 'current':
      return null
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
 *  balance — the inclusion explanation lives in the row's ACCESSIBLE
 *  CONTEXTUAL HELP (§9.1: title + aria description), not the printed
 *  footnote it previously was. */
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
    <div
      className="flex items-center justify-between"
      title={`${label}: counts documents with a remaining outstanding balance, including partially paid ones`}
    >
      <span className="text-[11px] text-slate-500">{label}</span>
      {pending ? (
        <Skeleton className="h-4 w-8" />
      ) : (
        <span
          className="text-xs font-semibold text-slate-800 tabular-nums"
          aria-label={`${label}: ${position.documents ?? 'unavailable'}${position.basis === 'missing' ? ', closing record unavailable' : ''}`}
        >
          {position.documents ?? '—'}
          {position.basis === 'missing' && (
            <span className="text-[10px] font-normal text-slate-400"> — unavailable</span>
          )}
        </span>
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

/** The retained outstanding positions of one financial-year context — the
 *  positions are period-independent, so they stay visible while the
 *  ACTIVITY figures reload for a newly selected period of the same FY. */
interface RetainedPositions {
  receivables: DashboardPosition
  payables: DashboardPosition
  fyEnd: string | undefined
}

export function SummaryCards({
  query,
  showTodayRow = true,
  fy = null,
  isHistorical = false,
}: {
  query: UseQueryResult<DashboardSummary>
  /** Whether the current-mode contract includes today's activity row
   *  (historical mode omits it — also while pending). */
  showTodayRow?: boolean
  /** The explicit FY context — the retention identity of the
   *  period-independent outstanding positions. */
  fy?: string | null
  /** Whether the user browses a closed FY (drives the truthful pending
   *  position caption). */
  isHistorical?: boolean
}) {
  const summary = query.data
  const pending = !summary && !query.isError
  const shimmering = useSkeletonDelay(pending)
  const fyEnd = summary?.fy.end_date
  const retentionKey = fy ?? 'open'

  // The last authoritative positions seen for THIS financial-year context
  // (either period's response carries the same period-independent
  // figures). A different FY context never inherits another year's
  // positions.
  const positionsRef = useRef<Map<string, RetainedPositions>>(new Map())
  useEffect(() => {
    if (summary) {
      positionsRef.current.set(retentionKey, {
        receivables: summary.receivables,
        payables: summary.payables,
        fyEnd: summary.fy.end_date,
      })
    }
  }, [summary, retentionKey])
  const retained = summary ? null : positionsRef.current.get(retentionKey) ?? null

  const receivables = summary?.receivables ?? retained?.receivables ?? pendingPosition(isHistorical)
  const payables = summary?.payables ?? retained?.payables ?? pendingPosition(isHistorical)
  // The activity cards (Sales / Purchases) are period-SCOPED: their values
  // are never retained across a period switch — the new selection's values
  // load into the permanent slots as placeholders first.
  const activityPending = pending
  // The position cards only pend when no authoritative figure exists for
  // this FY context at all.
  const positionPending = pending && !retained
  const retainedFyEnd = retained?.fyEnd
  const failed = query.isError && !summary

  return (
    <div className="space-y-3">
      {/* The ONE shared summary error indication: the four cards share one
          request, so ONE Retry — the grid itself stays fully mounted. */}
      {query.isError && !summary && (
        <div
          className="flex items-center justify-center gap-2 flex-wrap rounded-xl border border-rose-100 bg-rose-50/60 px-3 py-2"
          role="alert"
        >
          <p className="text-xs text-slate-600">
            Couldn't load the summary. Check your connection and try again.
          </p>
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => query.refetch()}>
            Retry
          </Button>
        </div>
      )}
      <div className={cn('grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3', shimmering && 'skeleton-shimmer')}>
        <MetricCard
          label="Sales"
          icon={TrendingUp}
          iconBg="bg-indigo-50 text-indigo-500"
          primary={summary?.sales.total ?? null}
          pending={activityPending}
          secondary={
            <ActivitySecondary
              today={summary?.sales.today ?? null}
              showTodayRow={showTodayRow}
              pending={activityPending}
              failed={failed}
            />
          }
        />
        <MetricCard
          label="Purchases"
          icon={ShoppingCart}
          iconBg="bg-violet-50 text-violet-500"
          primary={summary?.purchases.total ?? null}
          pending={activityPending}
          secondary={
            <ActivitySecondary
              today={summary?.purchases.today ?? null}
              showTodayRow={showTodayRow}
              pending={activityPending}
              failed={failed}
            />
          }
        />
        <PositionCard
          label="Receivables"
          icon={ArrowDownToLine}
          iconBg="bg-emerald-50 text-emerald-500"
          documentsLabel="Invoices"
          position={receivables}
          fyEnd={fyEnd ?? retainedFyEnd}
          pending={positionPending}
        />
        <PositionCard
          label="Payables"
          icon={ArrowUpFromLine}
          iconBg="bg-rose-50 text-rose-500"
          documentsLabel="Bills"
          position={payables}
          fyEnd={fyEnd ?? retainedFyEnd}
          pending={positionPending}
        />
      </div>
    </div>
  )
}
