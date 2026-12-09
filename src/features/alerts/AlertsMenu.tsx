// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AlertsMenu — the header home of the Alerts system: the grouped,
 * server-prepared attention overview (overdue receivables/payables,
 * aging stock, unconverted quotations, failed/unclear messages, FY
 * state, security and integration incidents — all computed and
 * persisted by the backend; React only renders the result).
 *
 * FLASH-FREE OPEN CONTRACT (the redesign mandate):
 *   - The panel appears INSTANTLY (no opacity fade over the page — the
 *     legacy `menu-fade-in` is deliberately absent here).
 *   - Stable geometry: the panel reserves its size from the first frame.
 *   - Cold load shows a STRUCTURAL skeleton (group-row shapes) gated by
 *     the 150ms threshold — a fast fetch never flashes placeholders.
 *   - Cached groups are RETAINED during background refreshes
 *     (stale-while-revalidate; never a loading-text-to-list jump).
 *   - Opening Alerts triggers no page-level query, no remount, no
 *     scroll or scrollbar change (the alert queries are lazy and
 *     ['alerts']-scoped).
 *
 * Navigation: groups expand into a secondary detail view INSIDE the
 * panel (Back returns to the cached overview instantly); every item
 * links to its typed source action.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  Bell,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  AlertTriangle,
  Info,
  Check,
  CheckCheck,
  EyeOff,
  Loader2,
} from 'lucide-react'
import {
  useAcknowledgeAlert,
  useAlertGroupItems,
  useAlertsGroups,
  useAlertsSummary,
  useDismissAlert,
  useMarkGroupRead,
  alertBadgeLabel,
  ALERT_ITEMS_PAGE_SIZE,
} from '@/features/alerts/useAlerts'
import { alertActionRoute, type Alert, type AlertGroup, type AlertSeverity } from '@/features/alerts/types'
import { Skeleton, SkeletonGroup, useSkeletonDelay } from '@/components/ui/Skeleton'
import { Tooltip } from '@/components/ui/Tooltip'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/components/ui/utils'

const SEVERITY_STYLES: Record<AlertSeverity, { icon: typeof AlertCircle; iconClass: string; titleClass: string }> = {
  critical: { icon: AlertCircle, iconClass: 'text-rose-500', titleClass: 'text-rose-700' },
  warning: { icon: AlertTriangle, iconClass: 'text-amber-500', titleClass: 'text-amber-700' },
  info: { icon: Info, iconClass: 'text-sky-500', titleClass: 'text-sky-700' },
}

/**
 * AlertsMenu renders the bell button; the panel state is managed by the
 * parent (open + close) so the shared outside-click/Escape dismissal of
 * the header owns it uniformly.
 */
export default function AlertsMenu({
  open,
  onToggle,
  onClose,
}: {
  open: boolean
  /** The bell button toggles the panel (the header owns the state). */
  onToggle: () => void
  /** The shared dismissal listener closes it (outside click / Escape). */
  onClose: () => void
}) {
  // The badge needs ONLY the summary (the shell never receives alert rows).
  const summary = useAlertsSummary()
  // The groups load lazily — only while the panel is open.
  const groups = useAlertsGroups(open)
  // The open group's detail view (secondary view inside the panel).
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const openGroupRef = useRef<string | null>(null)
  openGroupRef.current = openGroup

  const closePanel = useCallback(() => {
    setOpenGroup(null)
    onClose()
  }, [onClose])

  // When the panel closes from the outside (Escape / outside click), the
  // transient group view resets — reopening lands on the overview.
  useEffect(() => {
    if (!open) setOpenGroup(null)
  }, [open])

  const openGroupByKey = useCallback((key: string) => {
    setOpenGroup(key)
  }, [])
  const backToOverview = useCallback(() => {
    setOpenGroup(null)
  }, [])

  const count = summary.count
  const badgeClass =
    summary.highestSeverity === 'critical' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'

  return (
    <div className="relative">
      <Tooltip label="Alerts" disabled={open}>
        <button
          onClick={onToggle}
          aria-label={`Alerts${count > 0 ? `, ${count} active` : ''}`}
          aria-expanded={open}
          className={cn(
            'relative h-9 w-9 flex items-center justify-center rounded-lg border transition-colors select-none shrink-0',
            open
              ? 'bg-slate-100 border-slate-300 text-slate-900'
              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900',
          )}
        >
          {/* The bell stays centered and fully recognizable; the count badge
              anchors to the upper-right corner of the COMPLETE button (not
              the bell's own 16px box), so it never covers the icon's
              silhouette. The white ring separates the badge from the
              button border beneath it. Zero alerts render no badge. */}
          <Bell className="h-4 w-4" />
          {count > 0 && (
            <span
              className={cn(
                'absolute -top-1 -right-1 flex items-center justify-center min-w-[14px] h-[14px] px-[3px] rounded-full text-[9px] font-bold leading-none border border-white',
                badgeClass,
              )}
            >
              {alertBadgeLabel(count)}
            </span>
          )}
        </button>
      </Tooltip>

      {open && (
        /* The panel appears instantly — no opacity fade over the page
           (the flash-free contract). On narrow screens it is a fixed
           sheet below the header; from sm: up the compact dropdown. */
        <div className="fixed inset-x-2 top-[3.75rem] bg-white rounded-xl shadow-lg border border-slate-200 z-50 overflow-hidden sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-1.5 sm:w-80">
          {openGroup === null ? (
            <AlertsOverview
              count={count}
              groups={groups.groups}
              isLoading={groups.isLoading}
              isError={groups.isError}
              isRefreshing={groups.isRefreshing}
              onRetry={groups.refetch}
              onOpenGroup={openGroupByKey}
            />
          ) : (
            <AlertGroupDetail
              groupKey={openGroup}
              onBack={backToOverview}
              onNavigate={closePanel}
            />
          )}
        </div>
      )}
    </div>
  )
}

// ── The overview (group summaries) ───────────────────────────────────────────

function AlertsOverview({
  count,
  groups,
  isLoading,
  isError,
  isRefreshing,
  onRetry,
  onOpenGroup,
}: {
  count: number
  groups: AlertGroup[]
  isLoading: boolean
  isError: boolean
  isRefreshing: boolean
  onRetry: () => void
  onOpenGroup: (key: string) => void
}) {
  const showSkeleton = useSkeletonDelay(isLoading)
  return (
    <>
      <div className="flex items-center gap-1.5 px-4 pt-3 pb-2.5 border-b border-slate-100">
        <Bell className="w-3 h-3 text-slate-400" />
        <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400">Alerts</span>
        {count > 0 && (
          <span className="ml-auto text-[10px] text-slate-400">
            {count} {count === 1 ? 'alert' : 'alerts'}
          </span>
        )}
        {isRefreshing && <Loader2 className="w-3 h-3 text-slate-300 animate-spin ml-1.5" />}
      </div>

      {isLoading ? (
        /* Cold load: a STRUCTURAL skeleton — group-row shapes, one
           synchronized shimmer after the 150ms threshold (never on a
           fast fetch). Stable geometry: the panel size is final. */
        <div className="py-3 px-2 space-y-1">
          {showSkeleton ? (
            <SkeletonGroup active className="space-y-1">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="flex items-center gap-2.5 px-2 py-2">
                  <Skeleton className="w-3 h-3 rounded-full" />
                  <Skeleton className="h-3 flex-1" />
                  <Skeleton className="h-3 w-8" />
                </div>
              ))}
            </SkeletonGroup>
          ) : (
            <div className="py-6" />
          )}
        </div>
      ) : isError ? (
        <div className="px-4 py-5">
          <p className="text-[11px] text-rose-600 font-medium mb-2">Couldn't load alerts.</p>
          <button
            onClick={onRetry}
            className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 transition-colors"
          >
            Try again
          </button>
        </div>
      ) : groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 py-6">
          <div className="w-7 h-7 rounded-full bg-emerald-50 flex items-center justify-center">
            <span className="text-emerald-500 text-sm">✓</span>
          </div>
          <p className="text-[11px] text-slate-400">All clear</p>
        </div>
      ) : (
        /* The groups: server-ordered (critical first, then size). Cached
           rows stay exactly in place during a background refresh. */
        <ul className="max-h-[min(24rem,70vh)] overflow-y-auto divide-y divide-slate-50">
          {groups.map((group) => (
            <GroupRow key={group.key} group={group} onOpen={onOpenGroup} />
          ))}
        </ul>
      )}
    </>
  )
}

function GroupRow({ group, onOpen }: { group: AlertGroup; onOpen: (key: string) => void }) {
  const style = SEVERITY_STYLES[group.highestSeverity] ?? SEVERITY_STYLES.warning
  const Icon = style.icon
  // A single-alert group renders as an individual item (the mandate).
  const single = group.count === 1
  return (
    <li>
      <button
        onClick={() => onOpen(group.key)}
        className="w-full flex items-start gap-2.5 px-4 py-3 hover:bg-slate-50 transition-colors text-left group/row"
      >
        <Icon className={cn('w-3 h-3 mt-1 shrink-0', style.iconClass)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className={cn('text-[11px] font-semibold leading-none', style.titleClass)}>{group.title}</p>
            {group.unreadCount > 0 && (
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" aria-label={`${group.unreadCount} unread`} />
            )}
          </div>
          <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
            {group.totalAmount ? (
              <>
                {group.count} {group.count === 1 ? 'item' : 'items'} · {group.totalAmount}
              </>
            ) : (
              <>
                {group.count} {single ? 'alert' : 'items'} needing attention
              </>
            )}
          </p>
        </div>
        <ChevronRight className="w-3 h-3 text-slate-300 mt-1 shrink-0 group-hover/row:text-slate-400 transition-colors" />
      </button>
    </li>
  )
}

// ── The group detail (paginated items) ───────────────────────────────────────

function AlertGroupDetail({
  groupKey,
  onBack,
  onNavigate,
}: {
  groupKey: string
  onBack: () => void
  onNavigate: () => void
}) {
  const feed = useAlertGroupItems(groupKey)
  const markGroupRead = useMarkGroupRead()
  const acknowledge = useAcknowledgeAlert()
  const dismiss = useDismissAlert()
  const toast = useToast()
  const showSkeleton = useSkeletonDelay(feed.isLoading)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el || feed.isFetchingNextPage || !feed.hasNextPage) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 96) {
      feed.fetchNextPage()
    }
  }, [feed])

  const title = feed.items[0] ? feed.items[0].title.replace(/ \(90\+ days\)| \(60\+ days\)/, '') : groupTitleFallback(groupKey)

  return (
    <>
      <div className="flex items-center gap-1 px-2 pt-2.5 pb-2.5 border-b border-slate-100">
        <button
          onClick={onBack}
          aria-label="Back to alerts"
          className="flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          Back
        </button>
        <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-slate-400 truncate flex-1 text-center">
          {title}
        </span>
        {feed.items.length > 0 && (
          <Tooltip label="Mark all as read">
            <button
              onClick={() =>
                markGroupRead.mutate(groupKey, {
                  onSuccess: () => toast.success('Marked as read'),
                  onError: () => toast.error('Could not mark as read'),
                })
              }
              disabled={markGroupRead.isPending}
              aria-label="Mark all as read"
              className="flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:bg-slate-100 transition-colors disabled:opacity-50"
            >
              {markGroupRead.isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCheck className="w-3.5 h-3.5" />
              )}
            </button>
          </Tooltip>
        )}
      </div>

      {feed.isLoading ? (
        <div className="py-3 px-2 space-y-1">
          {showSkeleton ? (
            <SkeletonGroup active className="space-y-1">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="flex items-start gap-2.5 px-2 py-2">
                  <Skeleton className="w-3 h-3 rounded-full" />
                  <div className="flex-1 space-y-1">
                    <Skeleton className="h-3 w-2/3" />
                    <Skeleton className="h-2.5 w-full" />
                  </div>
                </div>
              ))}
            </SkeletonGroup>
          ) : (
            <div className="py-6" />
          )}
        </div>
      ) : feed.isError ? (
        <div className="px-4 py-5">
          <p className="text-[11px] text-rose-600 font-medium mb-2">Couldn't load these alerts.</p>
          <button
            onClick={() => feed.fetchNextPage()}
            className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 transition-colors"
          >
            Try again
          </button>
        </div>
      ) : feed.items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 py-6">
          <div className="w-7 h-7 rounded-full bg-emerald-50 flex items-center justify-center">
            <span className="text-emerald-500 text-sm">✓</span>
          </div>
          <p className="text-[11px] text-slate-400">Nothing needs attention here.</p>
        </div>
      ) : (
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="max-h-[min(24rem,70vh)] overflow-y-auto divide-y divide-slate-50"
        >
          {feed.items.map((alert) => (
            <AlertItemRow
              key={alert.id}
              alert={alert}
              onNavigate={onNavigate}
              onAcknowledge={() =>
                acknowledge.mutate(alert.id, {
                  onSuccess: () => toast.success('Acknowledged'),
                  onError: () => toast.error('Could not acknowledge'),
                })
              }
              onDismiss={() =>
                dismiss.mutate(alert.id, {
                  onSuccess: () => toast.success('Dismissed for you'),
                  onError: (error) => {
                    // 403: critical security/integration incidents cannot
                    // be dismissed while unresolved — surface the rule.
                    toast.error(
                      error instanceof Error && error.message.includes('cannot be dismissed')
                        ? 'Critical incidents cannot be dismissed while unresolved'
                        : 'Could not dismiss',
                    )
                  },
                })
              }
              busy={acknowledge.isPending || dismiss.isPending}
            />
          ))}
          {feed.isFetchingNextPage && (
            <div className="px-4 py-3 text-[11px] text-slate-400">Loading more…</div>
          )}
          {!feed.hasNextPage && feed.items.length > ALERT_ITEMS_PAGE_SIZE && (
            <div className="px-4 py-2.5 text-[10px] text-slate-300 text-center">End of list</div>
          )}
        </div>
      )}
    </>
  )
}

/** A human fallback while the first page loads (the title arrives with data). */
function groupTitleFallback(groupKey: string): string {
  const map: Record<string, string> = {
    'overdue-receivables': 'Overdue receivables',
    'overdue-payables': 'Overdue payables',
    'old-inventory': 'Aging purchased stock',
    'aging-trade-in-stock': 'Aging trade-in stock',
    'zero-stock': 'No stock on hand',
    'old-proformas': 'Unconverted quotations',
    'fy-ended': 'Financial year ended',
    'fy-closing-blocked': 'Closing blockers',
    'failed-message-jobs': 'Failed customer messages',
    'ambiguous-message-jobs': 'Unclear delivery outcomes',
    'user-setup-pending': 'Pending account setups',
    'security-incidents': 'Security incidents',
    'integration-incidents': 'Integration incidents',
  }
  return map[groupKey] ?? 'Alerts'
}

function AlertItemRow({
  alert,
  onNavigate,
  onAcknowledge,
  onDismiss,
  busy,
}: {
  alert: Alert
  onNavigate: () => void
  onAcknowledge: () => void
  onDismiss: () => void
  busy: boolean
}) {
  const style = SEVERITY_STYLES[alert.severity] ?? SEVERITY_STYLES.warning
  const Icon = style.icon
  const route = alert.action ? alertActionRoute(alert.action) : null
  return (
    <div className="px-4 py-3 hover:bg-slate-50 transition-colors">
      <div className="flex items-start gap-2.5">
        <Icon className={cn('w-3 h-3 mt-0.5 shrink-0', style.iconClass)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className={cn('text-[11px] font-semibold leading-none', style.titleClass)}>{alert.title}</p>
            {!alert.read && <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" aria-label="unread" />}
          </div>
          <p className="text-[11px] text-slate-500 leading-snug mt-0.5">{alert.message}</p>
          {route && (
            <Link
              to={route}
              onClick={onNavigate}
              className="inline-block text-[10px] font-semibold text-indigo-600 hover:text-indigo-800 mt-1 leading-none"
            >
              {alert.action?.label} →
            </Link>
          )}
          <div className="flex items-center gap-2 mt-1.5">
            {alert.acknowledged ? (
              <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 font-medium">
                <Check className="w-3 h-3" /> Acknowledged
              </span>
            ) : (
              <button
                onClick={onAcknowledge}
                disabled={busy}
                className="text-[10px] font-semibold text-slate-500 hover:text-slate-800 transition-colors disabled:opacity-50"
              >
                Acknowledge
              </button>
            )}
            {!alert.dismissed && (
              <Tooltip label="Hide this for me (the condition itself stays active)">
                <button
                  onClick={onDismiss}
                  disabled={busy}
                  aria-label="Dismiss for me"
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-400 hover:text-slate-700 transition-colors disabled:opacity-50"
                >
                  <EyeOff className="w-3 h-3" /> Dismiss
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
