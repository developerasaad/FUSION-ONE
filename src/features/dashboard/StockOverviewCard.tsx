// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * StockOverviewCard — the mobile-retail stock position: total phones in
 * stock, the regular/trade-in composition (units, one proportional bar
 * and the cost split), cost value, and — where evidence exists — the
 * listed selling value and the potential margin between them ("if sold at
 * listed prices"). Historical mode reads the frozen closing inventory
 * snapshot only: the closing record carries no listed selling prices, so
 * those figures are explicitly unavailable, never substituted from
 * present-day prices.
 */
import { Smartphone } from 'lucide-react'
import { Link } from 'react-router'
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'
import { useDashboardStock } from './api'
import { useSectionInView } from './useSectionInView'
import { SectionError, SectionRefreshing, sectionStates } from './SectionState'

function fmtMoney(value: number): string {
  return value.toLocaleString('en-IN', { maximumFractionDigits: 0 })
}

function ValueTile({
  label,
  value,
  caption,
  valueClassName = 'text-slate-900',
  pending,
}: {
  label: string
  value: string | null
  caption: string
  valueClassName?: string
  pending: boolean
}) {
  return (
    <div className="bg-slate-50 rounded-lg px-3 py-2.5">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">{label}</p>
      {pending ? (
        <Skeleton className="h-7 w-20" />
      ) : value === null ? (
        <p className="text-[11px] text-slate-400 leading-none pt-1.5">Not recorded at closing</p>
      ) : (
        <p className={cn('text-lg font-semibold tabular-nums leading-none', valueClassName)}>
          {value} <span className="text-[11px] font-normal text-slate-500">Rs.</span>
        </p>
      )}
      <p className="text-[10px] text-slate-400 mt-0.5">{caption}</p>
    </div>
  )
}

export function StockOverviewCard({ fy, readOnly }: { fy: string | null; readOnly: boolean }) {
  const [sectionRef, inView] = useSectionInView()
  const query = useDashboardStock(fy, { enabled: inView })
  const states = sectionStates(query, inView)
  const data = query.data
  const pending = !data && !states.error
  const shimmering = useSkeletonDelay(pending)

  const regularShare = data?.regularShare ?? null
  const tradeInShare = data?.tradeInShare ?? null
  const compositionKnown = regularShare !== null && tradeInShare !== null && (data?.totalUnits ?? 0) > 0

  return (
    <div ref={sectionRef} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 h-full">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Smartphone className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-xs font-semibold text-slate-500">Stock Overview</span>
        </div>
        {/* relative anchor: the zero-footprint indicator overlays the gap
            left of the row's right edge (never reserves layout space). */}
        <span className="relative flex">
          <SectionRefreshing active={states.refreshing} />
        </span>
      </div>

      {states.error ? (
        <SectionError onRetry={() => query.refetch()} message="Couldn't load the stock overview." />
      ) : (
        <div className={cn('flex flex-col gap-3', shimmering && 'skeleton-shimmer')}>
          <div className="grid grid-cols-2 gap-2">
            <div className="bg-slate-50 rounded-lg px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">In Stock</p>
              {pending ? (
                <Skeleton className="h-7 w-16" />
              ) : data?.totalUnits == null ? (
                <p className="text-lg font-semibold text-slate-400 tabular-nums leading-none">—</p>
              ) : (
                <p className="text-lg font-semibold text-slate-900 tabular-nums leading-none">
                  {data.totalUnits.toLocaleString('en-IN')}
                </p>
              )}
              <p className="text-[10px] text-slate-400 mt-0.5">phones</p>
            </div>
            <ValueTile
              label="Cost Value"
              value={data?.costValue != null ? fmtMoney(data.costValue) : null}
              caption={data?.basis === 'current' ? 'at purchase price' : 'recorded closing value'}
              pending={pending}
            />
            <ValueTile
              label="Selling Value"
              value={data?.sellingValue != null ? fmtMoney(data.sellingValue) : null}
              caption="at listed prices"
              pending={pending}
            />
            <ValueTile
              label="Potential Margin"
              value={data?.potentialMargin != null ? fmtMoney(data.potentialMargin) : null}
              caption="if sold at listed prices"
              valueClassName={
                (data?.potentialMargin ?? 0) > 0
                  ? 'text-emerald-600'
                  : (data?.potentialMargin ?? 0) < 0
                    ? 'text-rose-600'
                    : 'text-slate-400'
              }
              pending={pending}
            />
          </div>

          {/* The one stock-composition bar — regular vs trade-in units. */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-slate-400">
                Regular {pending ? '—' : `${data?.regularUnits ?? 0}`}
                {compositionKnown && ` · ${regularShare?.toFixed(0)}%`}
              </span>
              <span className="text-[10px] text-slate-400">
                Trade-in {pending ? '—' : `${data?.tradeInUnits ?? 0}`}
                {compositionKnown && ` · ${tradeInShare?.toFixed(0)}%`}
              </span>
            </div>
            <div className="flex h-1.5 w-full rounded-full overflow-hidden bg-slate-100">
              {compositionKnown && (
                <>
                  <div
                    className="h-full"
                    style={{ width: `${regularShare}%`, backgroundColor: '#4f46e5' }}
                    aria-hidden="true"
                  />
                  <div
                    className="h-full"
                    style={{ width: `${tradeInShare}%`, backgroundColor: '#0284c7' }}
                    aria-hidden="true"
                  />
                </>
              )}
            </div>
          </div>

          {data?.basis === 'missing' && (
            <p className="text-[10px] text-slate-400 -mt-1">
              No closing record exists for this financial year — its stock position cannot be shown.
            </p>
          )}
        </div>
      )}

      {!readOnly && (
        <Link to="/inventory" className="mt-auto">
          <p className="text-[11px] font-medium text-indigo-600 hover:text-indigo-800 transition-colors text-center">
            Manage inventory →
          </p>
        </Link>
      )}
    </div>
  )
}
