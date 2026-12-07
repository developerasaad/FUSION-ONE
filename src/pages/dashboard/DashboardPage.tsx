// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useDashboardData, RECENT_ACTIVITY_LIMIT } from '@/features/dashboard/api';
import type { DashboardActivity } from '@/features/dashboard/api';
import { Link } from 'react-router';
import {
  TrendingUp,
  Package,
  PlusCircle,
  ShoppingCart,
  ArrowDownToLine,
  ArrowUpFromLine,
  Smartphone,
  History,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Amount } from '@/components/ui/Amount';
import { cn } from '@/components/ui/utils';
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton';
import { PageContainer } from '@/components/ui/PageContainer';



// ─── MetricCard ───────────────────────────────────────────────────────────────

function MetricCard({
  label,
  primary,
  secondary,
  secondaryLabel,
  iconBg,
  icon: Icon,
  pending = false,
}: {
  label: string;
  primary: number;
  secondary?: number;
  secondaryLabel?: string;
  iconBg: string;
  icon: React.ElementType;
  /** True while the metric's value is unresolved — only the primary VALUE
   *  gets one quiet bar (the card, its label, icon and the static "This
   *  month" caption are real chrome); the secondary value shows a muted
   *  static "—" (a small number never animates). */
  pending?: boolean;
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
        ) : (
          <Amount value={primary} size="lg" />
        )}
        <span className="text-[10px] text-slate-400 font-medium">This month</span>
      </div>

      {secondary !== undefined && secondaryLabel && (
        <div className="flex items-center justify-between pt-2 mt-auto border-t border-slate-100">
          <span className="text-[10px] text-slate-400">{secondaryLabel}</span>
          {pending ? (
            <span className="text-sm font-semibold text-slate-300 tabular-nums" aria-label="Loading…">—</span>
          ) : (
            <Amount value={secondary} size="sm" dim={secondary === 0} />
          )}
        </div>
      )}
    </div>
  );
}

// ─── Stock Overview ───────────────────────────────────────────────────────────

/** One compact metric tile (the inventory card's tile language). */
function StockTile({
  label,
  value,
  caption,
  valueClassName = 'text-slate-900',
  pending = false,
}: {
  label: string;
  value: string;
  caption: string;
  valueClassName?: string;
  pending?: boolean;
}) {
  return (
    <div className="bg-slate-50 rounded-lg px-3 py-2.5">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">{label}</p>
      {pending ? (
        <Skeleton className="h-7 w-20" />
      ) : (
        <p className={cn('text-lg font-semibold tabular-nums leading-none', valueClassName)}>
          {value} <span className="text-[11px] font-normal text-slate-500">Rs.</span>
        </p>
      )}
      <p className="text-[10px] text-slate-400 mt-0.5">{caption}</p>
    </div>
  );
}

/** Compact money format for the stock tiles (whole rupees, en-IN grouping). */
function fmtMoney(value: number): string {
  return value.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

/**
 * STOCK OVERVIEW — the useful version of the old two-tile inventory card:
 * the same authoritative in-stock rows the inventory page lists, folded
 * into units, cost value, selling value and the potential margin between
 * them. Fixed size regardless of how many units exist.
 */
function StockOverview({
  metrics,
  isReadOnly,
  pending = false,
}: {
  metrics: {
    inStockCount: number;
    totalStockValue: number;
    totalStockSellingValue: number;
    stockPotentialMargin: number;
  };
  isReadOnly: boolean;
  /** True while the stock metrics are unresolved — tile VALUES skeletonize. */
  pending?: boolean;
}) {
  const margin =
    metrics.stockPotentialMargin > 0
      ? 'text-emerald-600'
      : metrics.stockPotentialMargin < 0
        ? 'text-rose-600'
        : 'text-slate-400';

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3 lg:col-span-2">
      <div className="flex items-center gap-1.5">
        <Smartphone className="w-3 h-3 text-slate-400" />
        <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Stock Overview</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="bg-slate-50 rounded-lg px-3 py-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">In Stock</p>
          {pending ? (
            <Skeleton className="h-7 w-16" />
          ) : (
            <p className="text-lg font-semibold text-slate-900 tabular-nums leading-none">
              {metrics.inStockCount.toLocaleString('en-IN')}
            </p>
          )}
          <p className="text-[10px] text-slate-400 mt-0.5">units</p>
        </div>
        <StockTile label="Cost Value" value={fmtMoney(metrics.totalStockValue)} caption="at purchase price" pending={pending} />
        <StockTile label="Selling Value" value={fmtMoney(metrics.totalStockSellingValue)} caption="at selling price" pending={pending} />
        <StockTile label="Potential Margin" value={fmtMoney(metrics.stockPotentialMargin)} caption="if sold at listed price" valueClassName={margin} pending={pending} />
      </div>
      {!isReadOnly && (
        <Link to="/inventory" className="mt-auto">
          <p className="text-[11px] font-medium text-indigo-600 hover:text-indigo-800 transition-colors text-center">
            Manage inventory →
          </p>
        </Link>
      )}
    </div>
  );
}

// ─── Recent Activity ──────────────────────────────────────────────────────────

/** The type chip of one activity row — the app's existing color language. */
const ACTIVITY_TYPES: Record<
  DashboardActivity['kind'],
  { label: string; chip: string; primary: string }
> = {
  sale:        { label: 'Sale',        chip: 'bg-emerald-50 text-emerald-700',  primary: 'text-emerald-700' },
  purchase:    { label: 'Purchase',    chip: 'bg-indigo-50 text-indigo-700',    primary: 'text-indigo-700' },
  payment_in:  { label: 'Payment In',  chip: 'bg-sky-50 text-sky-700',          primary: 'text-sky-700' },
  payment_out: { label: 'Payment Out', chip: 'bg-rose-50 text-rose-600',        primary: 'text-rose-600' },
};

/**
 * RECENT ACTIVITY — a fixed-size preview of the latest business events
 * (sales, purchases, payments), derived from the same transaction data
 * the dashboard already folds. Purely a preview: no "view all" action,
 * no internal scrolling — at most RECENT_ACTIVITY_LIMIT rows.
 */
/** One activity row's placeholder — the loaded row's geometry with a
 *  quiet block count: reserved space for the type chip (badges never
 *  shimmer), ONE text bar, ONE amount bar. No per-line date bar. */
function ActivityRowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      {/* Reserved chip zone — the loaded row's leading badge slot, kept as
          blank space so the row keeps its geometry without a shimmering
          badge-sized bar. */}
      <span className="w-16 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <Skeleton className="h-3 w-36 max-w-full" />
      </div>
      <div className="shrink-0 flex flex-col items-end gap-1.5">
        <Skeleton className="h-4 w-16" />
      </div>
    </div>
  );
}

function RecentActivity({ activity, pending = false }: { activity: DashboardActivity[]; pending?: boolean }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 flex flex-col min-h-0 lg:col-span-3">
      <div className="flex items-center gap-1.5 px-4 pt-4 pb-3 border-b border-slate-100">
        <History className="w-3 h-3 text-slate-400" />
        <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Recent Activity</span>
        <span className="ml-auto text-[10px] text-slate-400">This FY</span>
      </div>
      {pending ? (
        <div className="flex-1 divide-y divide-slate-50" role="status" aria-live="polite">
          <span className="sr-only">Loading recent activity…</span>
          {/* A quiet preview — three rows, not the full five. */}
          {[...Array(3)].map((_, i) => (
            <ActivityRowSkeleton key={i} />
          ))}
        </div>
      ) : activity.length === 0 ? (
        <div className="flex-1 flex items-center justify-center py-8 text-xs text-slate-400">
          No activity in this financial year yet.
        </div>
      ) : (
        <div className="flex-1 divide-y divide-slate-50">
          {activity.map((event, i) => {
            const type = ACTIVITY_TYPES[event.kind];
            // Invoices identify the event; payments identify the party.
            const primary = event.billNumber ?? event.partyName ?? '—';
            const secondary = event.billNumber ? (event.partyName ?? '—') : null;
            return (
              <div key={`${event.kind}-${event.billNumber ?? event.partyName ?? 'x'}-${event.date}-${i}`} className="flex items-center gap-3 px-4 py-2.5">
                <span className={cn('shrink-0 rounded px-1.5 py-1 text-[9px] font-bold uppercase tracking-wider leading-none', type.chip)}>
                  {type.label}
                </span>
                <div className="min-w-0 flex-1">
                  <p className={cn('truncate text-xs font-semibold tabular-nums leading-tight', type.primary)}>{primary}</p>
                  {secondary && <p className="truncate text-[10px] text-slate-400 leading-tight mt-0.5">{secondary}</p>}
                </div>
                <div className="shrink-0 flex flex-col items-end">
                  <Amount value={event.amount} size="sm" dim={event.amount === 0} />
                  <p className="text-[10px] text-slate-400 tabular-nums leading-tight mt-0.5">{event.date}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function DashboardPage() {
  // The explicit historical FY context — null in normal operation, a
  // closed-fy id when the user is browsing history. The backend resolves
  // the open year itself when `fy` is null; no `/api/financial-years`
  // discovery fetch happens.
  const { fy, isHistorical } = useHistoricalFY();

  const dashboardQuery = useDashboardData(fy);

  // The backend echoes the resolved FY in every dashboard response — use
  // it for the FY label + read-only mode (no prior FY discovery fetch).
  const fyEcho = dashboardQuery.data?.fy;
  const isReadOnly = isHistorical || (fyEcho?.readOnly ?? false);
  const fyLabel = fyEcho?.label ?? '—';

  // First-load gate for the dashboard's VALUES (the page shell, header row
  // and action buttons are static and always render): a genuine first load
  // for the working year's query key — app boot or a year SWITCH, where
  // showing the previous year's numbers would be wrong. A cached remount
  // renders the real dashboard immediately; a same-key background
  // revalidation keeps the page visible with the subtle opacity dim below.
  const dataPending = dashboardQuery.isLoading && !dashboardQuery.data;

  // Loading threshold: placeholder geometry renders immediately, the sweep
  // only starts if the wait becomes noticeable. Never delays data.
  const shimmering = useSkeletonDelay(dataPending);

  const data = dashboardQuery.data;
  const metrics = data?.metrics ?? {
    inStockCount: 0,
    totalStockValue: 0,
    totalStockSellingValue: 0,
    stockPotentialMargin: 0,
    todaySales: 0,
    thisMonthSales: 0,
    todayPurchases: 0,
    thisMonthPurchases: 0,
    totalDuesToReceive: 0,
    totalPayables: 0,
  };
  const recentActivity = (data?.recentActivity ?? []).slice(0, RECENT_ACTIVITY_LIMIT);

  // Dim slightly while a background revalidation is running (short opacity
  // transition only — the layout never moves).
  const dimming = dashboardQuery.isFetching && !!dashboardQuery.data ? 'opacity-70 pointer-events-none' : '';

  return (
    <PageContainer variant="standard">
      <div className={cn('space-y-5 transition-opacity duration-150', dimming)}>

        {/* ── header row — static from frame 1 (title, FY subtitle slot and
            the action trio; none of them needs dashboard data) ───────────── */}
        <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Overview</h1>
          <p className="text-[11px] text-slate-400 mt-1">
            FY {fyLabel}{isReadOnly ? ' · Read only' : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isReadOnly ? (
            <>
              <Button disabled size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                <PlusCircle className="h-3.5 w-3.5" /> New Sale
              </Button>
              <Button disabled size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                <ShoppingCart className="h-3.5 w-3.5" /> New Purchase
              </Button>
            </>
          ) : (
            <>
              <Link to="/sales/new">
                <Button size="sm" className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
                  <PlusCircle className="h-3.5 w-3.5" /> New Sale
                </Button>
              </Link>
              <Link to="/purchases/new">
                <Button size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                  <ShoppingCart className="h-3.5 w-3.5" /> New Purchase
                </Button>
              </Link>
              <Link to="/inventory">
                <Button size="sm" variant="outline" className="gap-1.5 text-xs h-8">
                  <Package className="h-3.5 w-3.5" /> Add Stock
                </Button>
              </Link>
            </>
          )}
        </div>
      </div>

      {/* ── metric cards — real cards; only the VALUE slots skeletonize ── */}
      <div className={cn('grid grid-cols-2 lg:grid-cols-4 gap-3', shimmering && 'skeleton-shimmer')}>
        <MetricCard label="Sales"      primary={metrics.thisMonthSales}     secondary={metrics.todaySales}     secondaryLabel="Today" iconBg="bg-indigo-50 text-indigo-500"  icon={TrendingUp}      pending={dataPending} />
        <MetricCard label="Purchases"  primary={metrics.thisMonthPurchases} secondary={metrics.todayPurchases} secondaryLabel="Today" iconBg="bg-violet-50 text-violet-500"  icon={ShoppingCart}    pending={dataPending} />
        <MetricCard label="To Receive" primary={metrics.totalDuesToReceive}                                                           iconBg="bg-emerald-50 text-emerald-500" icon={ArrowDownToLine}  pending={dataPending} />
        <MetricCard label="To Pay"     primary={metrics.totalPayables}                                                                iconBg="bg-rose-50 text-rose-500"     icon={ArrowUpFromLine}  pending={dataPending} />
      </div>

      {/* ── lower row: stock overview (compact) | recent activity (wider) —
          real card containers with interior value skeletons; the cards are
          TOP-ALIGNED at natural height (the grid never stretches one to
          the other's height) ─────────────────────────────────────────── */}
      <div className={cn('grid grid-cols-1 lg:grid-cols-5 gap-3 items-start', shimmering && 'skeleton-shimmer')}>
        <StockOverview metrics={metrics} isReadOnly={isReadOnly} pending={dataPending} />
        <RecentActivity activity={recentActivity} pending={dataPending} />
      </div>
    </div>
    </PageContainer>
  );
}
