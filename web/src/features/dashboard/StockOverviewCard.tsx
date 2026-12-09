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
 *
 * PERMANENT STRUCTURE (static interface, dynamic data): the header, all
 * four valuation tiles (each with a fixed-height value slot), the
 * composition labels + bar region and the contextual status slot stay
 * mounted through deferred, loading, empty, historical-unavailable and
 * error states. Only the values inside the permanent slots are dynamic:
 * pending renders slot-matched placeholders, a failed request renders the
 * local Retry in the status slot with unavailable placeholders, null
 * historical figures render truthful "not recorded" / em-dash values —
 * never zeros for unrecorded evidence, and never a replaced card body.
 */
import { Smartphone } from 'lucide-react'
import { Link } from 'react-router'
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'
import { useDashboardStock } from './api'
import { useSectionInView } from './useSectionInView'
import {
  SectionErrorInline,
  SectionRefreshing,
  SectionRefreshFailed,
  sectionStates,
} from './SectionState'

function fmtMoney(value: number): string {
  return value.toLocaleString('en-IN', { maximumFractionDigits: 0 })
}

/** One valuation tile. The value slot has ONE fixed height (28px) shared
 *  by the pending skeleton, the explicit unavailable text and the loaded
 *  figure — the tile's geometry never changes with its state. The null
 *  placeholder is TRUTH-SCOPED by the caller: a value the response
 *  established as unrecorded reads "Not recorded at closing"; a value
 *  that is unknown because the request failed reads the neutral em
 *  dash — never a false factual assertion about a closing record. */
function ValueTile({
  label,
  value,
  caption,
  valueClassName = 'text-slate-900',
  pending,
  unresolvedText = '—',
}: {
  label: string
  value: string | null
  caption: string
  valueClassName?: string
  pending: boolean
  /** The text rendered when the value is null AND the response did not
   *  establish it as deliberately unrecorded (a failed request, or a
   *  resolved-null the card explains through its status slot). */
  unresolvedText?: string
}) {
  return (
    <div className="bg-slate-50 rounded-lg px-3 py-2.5 flex flex-col">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">{label}</p>
      <div className="h-7 flex items-center">
        {pending ? (
          <Skeleton className="h-4 w-20" />
        ) : value === null ? (
          unresolvedText === '—' ? (
            <p className="text-lg font-semibold text-slate-400 leading-none">—</p>
          ) : (
            <p className="text-[11px] text-slate-400 leading-none">{unresolvedText}</p>
          )
        ) : (
          <p className={cn('text-lg font-semibold tabular-nums leading-none', valueClassName)}>
            {value} <span className="text-[11px] font-normal text-slate-500">Rs.</span>
          </p>
        )}
      </div>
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
        {/* relative anchor: the zero-footprint indicators overlay the gap
            left of the row's right edge (never reserves layout space). */}
        <span className="relative flex">
          {states.refreshFailed && <SectionRefreshFailed onRetry={() => query.refetch()} />}
          <SectionRefreshing active={states.refreshing} />
        </span>
      </div>

      {/* The permanent valuation grid — identical structure in every
          state; only the value slots' contents are dynamic. */}
      <div className={cn('flex flex-col gap-3', shimmering && 'skeleton-shimmer')}>
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-slate-50 rounded-lg px-3 py-2.5 flex flex-col">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">In Stock</p>
            <div className="h-7 flex items-center">
              {pending ? (
                <Skeleton className="h-4 w-16" />
              ) : data?.totalUnits == null ? (
                <p className="text-lg font-semibold text-slate-400 tabular-nums leading-none">—</p>
              ) : (
                <p className="text-lg font-semibold text-slate-900 tabular-nums leading-none">
                  {data.totalUnits.toLocaleString('en-IN')}
                </p>
              )}
            </div>
            <p className="text-[10px] text-slate-400 mt-0.5">phones</p>
          </div>
          <ValueTile
            label="Cost Value"
            value={data?.costValue != null ? fmtMoney(data.costValue) : null}
            caption={
              data
                ? data.basis === 'current'
                  ? 'at purchase price'
                  : 'recorded closing value'
                : // No response yet (pending/error): the caption states the
                  // browsing MODE's basis truthfully, never a resolved claim.
                  readOnly
                  ? 'recorded closing value'
                  : 'at purchase price'
            }
            pending={pending}
            unresolvedText={data ? 'Not recorded at closing' : '—'}
          />
          <ValueTile
            label="Selling Value"
            value={data?.sellingValue != null ? fmtMoney(data.sellingValue) : null}
            caption="at listed prices"
            pending={pending}
            unresolvedText={data ? 'Not recorded at closing' : '—'}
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
            unresolvedText={data ? 'Not recorded at closing' : '—'}
          />
        </div>

        {/* The one stock-composition bar — regular vs trade-in units. The
            labels and the track stay allocated in every state; unrecorded
            source figures render unavailable placeholders (never zeros),
            and a zero stock renders the authoritative zeros without
            inventing a composition ratio for a zero denominator. */}
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-slate-400">
              Regular{' '}
              {pending || data?.regularUnits == null ? '—' : `${data.regularUnits}`}
              {compositionKnown && ` · ${regularShare?.toFixed(0)}%`}
            </span>
            <span className="text-[10px] text-slate-400">
              Trade-in {pending || data?.tradeInUnits == null ? '—' : `${data.tradeInUnits}`}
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

        {/* The contextual status slot — permanently allocated, so a notice
            or the error + Retry never moves the card or its neighbours. */}
        <div className="min-h-[30px] flex items-center justify-center">
          {states.error ? (
            <SectionErrorInline onRetry={() => query.refetch()} message="Couldn't load the stock overview." />
          ) : (
            data?.basis === 'missing' && (
              <p className="text-[10px] text-slate-400 text-center">
                No closing record exists for this financial year — its stock position cannot be shown.
              </p>
            )
          )}
        </div>
      </div>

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
