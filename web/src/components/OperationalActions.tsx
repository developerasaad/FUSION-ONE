// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * OperationalActions — the application's ONE definition of the three
 * business quick-actions (New Sale, New Purchase, Add Stock), relocated
 * from the Dashboard into the global header.
 *
 * ONE action list feeds BOTH presentations:
 *  - wide windows: the three labeled buttons (New Sale primary, the other
 *    two outlined);
 *  - narrow windows: the consolidated "New ▾" menu (the shared ActionMenu
 *    popover with keyboard navigation, Escape/outside dismissal and
 *    viewport-anchored positioning).
 * The switch is a viewport media query — only one presentation is mounted
 * at a time; there are no separate action definitions, navigation targets
 * or permission states for the two modes.
 *
 * Authorization: the only frontend gate is the explicit historical
 * financial-year context (`?fy=` — useHistoricalFY, URL-derived, no fetch);
 * while the user deliberately browses a closed year the actions disable
 * (financial mutations are read-only there). The header depends on NO
 * Dashboard summary query — no financial metrics are fetched merely to
 * decide whether creation actions are available. The backend remains the
 * final enforcement boundary: the editors themselves refuse to mount for
 * closed financial years (the existing editor guard redirects).
 *
 * Repeated-click guard: navigating to the already-active editor is a no-op
 * (useRouteNavigate) — no duplicate history entries, no form reset.
 */
import { useLocation } from 'react-router'
import { MessageCircle, Package, PlusCircle, ShoppingCart } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ActionMenu, type ActionMenuItem } from '@/components/ui/ActionMenu'
import { Tooltip } from '@/components/ui/Tooltip'
import { cn } from '@/components/ui/utils'
import { useMediaQuery } from '@/components/ui/use-media-query'
import { useRouteNavigate } from '@/components/useRouteNavigate'
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY'

/** The breakpoint below which the three labeled actions consolidate. */
const EXPANDED_MIN_WIDTH = '(min-width: 768px)'

interface OperationalAction {
  key: string
  label: string
  to: string
  icon: typeof PlusCircle
  variant: 'primary' | 'outline'
}

/** The ONE action list — destinations verified against the router. */
const OPERATIONAL_ACTIONS: readonly OperationalAction[] = [
  { key: 'new-sale', label: 'New Sale', to: '/sales/new', icon: PlusCircle, variant: 'primary' },
  { key: 'new-purchase', label: 'New Purchase', to: '/purchases/new', icon: ShoppingCart, variant: 'outline' },
  { key: 'add-stock', label: 'Add Stock', to: '/inventory', icon: Package, variant: 'outline' },
] as const

export function OperationalActions() {
  const wide = useMediaQuery(EXPANDED_MIN_WIDTH)
  const go = useRouteNavigate()
  // The ONLY frontend gate: the explicit URL-derived historical context.
  // While browsing a closed FY the actions disable; every other check
  // (session, role, editor availability) stays where it already lives —
  // the router guards and the backend.
  const { isHistorical } = useHistoricalFY()

  if (wide) {
    return (
      <div className="flex items-center gap-2">
        {OPERATIONAL_ACTIONS.map((action) => (
          <Button
            key={action.key}
            size="sm"
            variant={action.variant}
            disabled={isHistorical}
            onClick={() => go(action.to)}
            className="h-9 text-xs"
          >
            <action.icon className="h-3.5 w-3.5" />
            {action.label}
          </Button>
        ))}
      </div>
    )
  }

  // Narrow windows: the consolidated "New ▾" menu over the same action
  // definitions, navigation and permission state.
  const menuItems: ActionMenuItem[] = OPERATIONAL_ACTIONS.map((action) => ({
    icon: action.icon,
    label: action.label,
    onClick: () => go(action.to),
  }))

  return (
    <ActionMenu
      items={menuItems}
      disabled={isHistorical}
      triggerLabel="Create new records"
      triggerClassName="text-xs font-semibold"
      triggerContent={
        <span className="flex items-center gap-1.5">
          <PlusCircle className="h-3.5 w-3.5" />
          New
          <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" aria-hidden="true">
            <path d="M2.5 4.5L6 8L9.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      }
    />
  )
}

/**
 * The icon-only Messages control of the global header. Destination,
 * active-route treatment and accessible name are unchanged; the visible
 * label moved into the shared Tooltip (never the accessible name — the
 * button carries aria-label="Messages"). Repeated clicks on the active
 * control perform no navigation (no duplicate history entries).
 */
export function MessagesControl() {
  const go = useRouteNavigate()
  const { pathname } = useLocation()
  const active = pathname.startsWith('/messages')
  return (
    <Tooltip label="Messages">
      <button
        type="button"
        onClick={() => go('/messages')}
        aria-label="Messages"
        aria-current={active ? 'page' : undefined}
        className={cn(
          'h-9 w-9 flex items-center justify-center rounded-lg border transition-colors select-none shrink-0',
          active
            ? 'bg-indigo-50 border-indigo-100 text-indigo-700 hover:bg-indigo-100 hover:border-indigo-200'
            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900',
        )}
      >
        <MessageCircle className="h-4 w-4" />
      </button>
    </Tooltip>
  )
}
