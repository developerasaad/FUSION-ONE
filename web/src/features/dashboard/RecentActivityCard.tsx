// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * RecentActivityCard — the bounded preview of the selected financial
 * year's latest business events (its own scope, independent of the
 * activity-period filter). Backend-ordered and limited to five records
 * with stable record identities; virtual acquisition bills are excluded
 * from ordinary commercial activity, cancelled documents are explicitly
 * distinguished, and every record links to its existing transaction page.
 *
 * PERMANENT STRUCTURE (static interface, dynamic data): the card reserves
 * its five-record presentation from the first frame. Every record row —
 * loading skeleton and real record alike — occupies the SAME fixed row
 * slot, so any mix of records, fewer records, an empty result, a failed
 * request or a background refresh keeps the card's allocated height
 * exactly:
 *
 *   pending  → five slot-matched skeleton rows;
 *   loaded   → the actual records + neutral unused trailing slots;
 *   empty    → the same allocated region with the concise message;
 *   error    → the same allocated region with the local Retry;
 *   long party names / bill numbers truncate (shared Tooltip conventions)
 *             and never increase the card height.
 *
 * A cancelled document folds its "Cancelled" indication into the record's
 * second line (alongside the party when one exists) — every row keeps the
 * two-line geometry. No transactions are ever invented.
 */
import { Link } from 'react-router'
import { History, Smartphone } from 'lucide-react'
import { Amount } from '@/components/ui/Amount'
import { Skeleton } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'
import { Button } from '@/components/ui/Button'
import { useDashboardRecentActivity, type DashboardActivityRecord } from './api'
import { useSectionInView } from './useSectionInView'
import {
  SectionRefreshing,
  SectionRefreshFailed,
  sectionStates,
} from './SectionState'

/** The reserved record-row count — the card's presentation maximum. */
const MAX_ROWS = 5
/** The ONE fixed row-slot height shared by real records, skeletons and
 *  empty trailing space (measured from the approved two-line row).
 *  box-sizing: border-box keeps the row dividers INSIDE the slot, so the
 *  whole list region is exactly MAX_ROWS slots tall in every state. */
const ROW_SLOT_CLASS = 'h-14'
/** The permanent list-region height: the five fixed slots. The empty and
 *  error states center inside the SAME allocation — never a shorter card. */
const LIST_REGION_STYLE = { minHeight: MAX_ROWS * 56 } as const

const ACTIVITY_TYPES: Record<
  DashboardActivityRecord['kind'],
  { label: string; chip: string; primary: string; to: (recordId: string) => string }
> = {
  sale: {
    label: 'Sale',
    chip: 'bg-emerald-50 text-emerald-700',
    primary: 'text-emerald-700',
    to: (id) => `/sales/${id}`,
  },
  purchase: {
    label: 'Purchase',
    chip: 'bg-indigo-50 text-indigo-700',
    primary: 'text-indigo-700',
    to: (id) => `/purchases/${id}`,
  },
  payment_in: {
    label: 'Payment In',
    chip: 'bg-sky-50 text-sky-700',
    primary: 'text-sky-700',
    to: () => '/payments',
  },
  payment_out: {
    label: 'Payment Out',
    chip: 'bg-rose-50 text-rose-600',
    primary: 'text-rose-600',
    to: () => '/payments',
  },
}

function ActivityRowSkeleton() {
  return (
    <div className={cn('flex items-center gap-3 px-4', ROW_SLOT_CLASS)}>
      <span className="w-16 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <Skeleton className="h-3 w-36 max-w-full" />
      </div>
      <div className="shrink-0 flex flex-col items-end gap-1.5">
        <Skeleton className="h-4 w-16" />
      </div>
    </div>
  )
}

/** One real record row — the fixed two-line geometry: the primary
 *  identifier, one contextual second line (party name, or the cancelled
 *  indication with the party), the amount and the date/device line. */
function ActivityRow({ record }: { record: DashboardActivityRecord }) {
  const type = ACTIVITY_TYPES[record.kind]
  const cancelled = record.status === 'cancelled'
  const primary = record.billNumber ?? record.partyName ?? '—'
  // The one second line: the party name (when the primary is a bill
  // number), or the cancelled indication with the party folded in.
  const secondary = cancelled
    ? record.billNumber && record.partyName
      ? `Cancelled · ${record.partyName}`
      : 'Cancelled document'
    : record.billNumber
      ? (record.partyName ?? '—')
      : null
  return (
    <Link
      to={type.to(record.recordId)}
      className={cn('flex items-center gap-3 px-4 hover:bg-slate-50/70 transition-colors', ROW_SLOT_CLASS)}
    >
      <span
        className={cn(
          'shrink-0 rounded px-1.5 py-1 text-[9px] font-bold uppercase tracking-wider leading-none',
          cancelled ? 'bg-slate-100 text-slate-400 line-through' : type.chip,
        )}
      >
        {type.label}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn('truncate text-xs font-semibold tabular-nums leading-tight', cancelled ? 'text-slate-400' : type.primary)}>
          {primary}
        </p>
        {secondary && <p className="truncate text-[10px] text-slate-400 leading-tight mt-0.5">{secondary}</p>}
      </div>
      <div className="shrink-0 flex flex-col items-end">
        <Amount value={record.amount} size="sm" dim={cancelled || record.amount === 0} />
        <p className="text-[10px] text-slate-400 tabular-nums leading-tight mt-0.5 flex items-center gap-1">
          {record.devices != null && (
            <span className="inline-flex items-center gap-0.5">
              <Smartphone className="w-2.5 h-2.5 text-slate-300" aria-hidden="true" />
              {record.devices}
            </span>
          )}
          {record.date}
        </p>
      </div>
    </Link>
  )
}

export function RecentActivityCard({ fy }: { fy: string | null }) {
  const [sectionRef, inView] = useSectionInView()
  const query = useDashboardRecentActivity(fy, { enabled: inView })
  const states = sectionStates(query, inView)
  const data = query.data

  const records = data?.records ?? []

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-1.5 px-4 pt-4 pb-3 border-b border-slate-100">
        <History className="w-3.5 h-3.5 text-slate-400" />
        <span className="text-xs font-semibold text-slate-500">Recent Activity</span>
        <span className="relative ml-auto flex items-center gap-2">
          {states.refreshFailed && <SectionRefreshFailed onRetry={() => query.refetch()} />}
          <SectionRefreshing active={states.refreshing} />
          <span className="text-[10px] text-slate-400">This FY</span>
        </span>
      </div>

      {/* The permanent five-record region: loading placeholders, real
          records, fewer-record trailing space, the empty message and the
          error + Retry all render inside the SAME allocated region. */}
      {states.error ? (
        <div
          className="flex-1 flex flex-col items-center justify-center gap-2 text-center"
          style={LIST_REGION_STYLE}
        >
          <p className="text-xs text-slate-500 max-w-[300px]">Couldn't load the recent activity.</p>
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => query.refetch()}>
            Retry
          </Button>
        </div>
      ) : !data ? (
        <div className="flex-1 divide-y divide-slate-50" role="status" aria-live="polite">
          <span className="sr-only">Loading recent activity…</span>
          {[...Array(MAX_ROWS)].map((_, i) => (
            <ActivityRowSkeleton key={i} />
          ))}
        </div>
      ) : records.length === 0 ? (
        <div
          className="flex-1 flex items-center justify-center text-xs text-slate-400"
          style={LIST_REGION_STYLE}
        >
          No activity in this financial year yet.
        </div>
      ) : (
        <div className="flex-1">
          <div className="divide-y divide-slate-50">
            {records.slice(0, MAX_ROWS).map((record) => (
              <ActivityRow key={record.recordId} record={record} />
            ))}
          </div>
          {/* Neutral unused space when fewer than five records exist — the
              card keeps its five-record allocation. The trailing slots
              carry no dividers (they are blank space, not empty rows). */}
          <div aria-hidden="true">
            {[...Array(Math.max(0, MAX_ROWS - records.length))].map((_, i) => (
              <div key={`pad-${i}`} className={ROW_SLOT_CLASS} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
