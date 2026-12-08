// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * RecentActivityCard — the bounded preview of the selected financial
 * year's latest business events (its own scope, independent of the
 * activity-period filter). Backend-ordered and limited to five records
 * with stable record identities; virtual acquisition bills are excluded
 * from ordinary commercial activity, cancelled documents are explicitly
 * distinguished, and every record links to its existing transaction page.
 */
import { Link } from 'react-router'
import { History, Smartphone } from 'lucide-react'
import { Amount } from '@/components/ui/Amount'
import { Skeleton } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'
import { useDashboardRecentActivity, type DashboardActivityRecord } from './api'
import { useSectionInView } from './useSectionInView'
import { SectionError, SectionRefreshing, sectionStates } from './SectionState'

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
    <div className="flex items-center gap-3 px-4 py-2.5">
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

export function RecentActivityCard({ fy }: { fy: string | null }) {
  const [sectionRef, inView] = useSectionInView()
  const query = useDashboardRecentActivity(fy, { enabled: inView })
  const states = sectionStates(query, inView)
  const data = query.data

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-1.5 px-4 pt-4 pb-3 border-b border-slate-100">
        <History className="w-3 h-3 text-slate-400" />
        <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Recent Activity</span>
        <span className="ml-auto flex items-center gap-2">
          <SectionRefreshing active={states.refreshing} />
          <span className="text-[10px] text-slate-400">This FY</span>
        </span>
      </div>

      {states.error ? (
        <SectionError onRetry={() => query.refetch()} message="Couldn't load the recent activity." />
      ) : !data ? (
        <div className="flex-1 divide-y divide-slate-50" role="status" aria-live="polite">
          <span className="sr-only">Loading recent activity…</span>
          {[...Array(3)].map((_, i) => (
            <ActivityRowSkeleton key={i} />
          ))}
        </div>
      ) : data.records.length === 0 ? (
        <div className="flex-1 flex items-center justify-center py-8 text-xs text-slate-400">
          No activity in this financial year yet.
        </div>
      ) : (
        <div className="flex-1 divide-y divide-slate-50">
          {data.records.map((record) => {
            const type = ACTIVITY_TYPES[record.kind]
            const cancelled = record.status === 'cancelled'
            const primary = record.billNumber ?? record.partyName ?? '—'
            const secondary = record.billNumber ? (record.partyName ?? '—') : null
            return (
              <Link
                key={record.recordId}
                to={type.to(record.recordId)}
                className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50/70 transition-colors"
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
                  {cancelled && (
                    <p className="truncate text-[10px] text-slate-400 leading-tight mt-0.5">Cancelled document</p>
                  )}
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
          })}
        </div>
      )}
    </div>
  )
}
