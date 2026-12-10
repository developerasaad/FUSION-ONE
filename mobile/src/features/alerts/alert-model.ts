// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Alert model + the typed action navigation — the MOBILE mirror of the
 * web target's features/alerts/types.ts: the server owns persistence,
 * lifecycle, grouping, counts, severity, amounts and pagination; the app
 * only displays the prepared results.
 *
 * The typed action contract is identical to the web's: the server sends
 * actionType + optional id; the FIXED map below renders the navigation (the
 * MOBILE route destinations). The server never sends raw URLs, and no
 * screen ever constructs business navigation from arbitrary source strings.
 */
import type { Href } from 'expo-router'

/** How urgently a condition deserves attention (server-computed). */
export type AlertSeverity = 'critical' | 'warning' | 'info'

/** The business area that owns the condition. */
export type AlertDomain =
  | 'sales'
  | 'purchases'
  | 'inventory'
  | 'financial_year'
  | 'messaging'
  | 'users'
  | 'integrations'

/** The typed source navigation the server sends. */
export type AlertActionType =
  | 'sale'
  | 'purchase'
  | 'proforma'
  | 'inventory'
  | 'inventory_page'
  | 'purchases_new'
  | 'financial_year'
  | 'financial_year_page'
  | 'messages_page'
  | 'users_page'
  | 'sales_page'
  | 'purchases_page'
  | 'proformas_page'

/** The safe, typed source navigation. */
export interface AlertAction {
  type: AlertActionType
  id?: string
  label: string
}

/** One persisted alert occurrence with composed display text. */
export interface Alert {
  id: string
  type: string
  domain: AlertDomain
  groupKey: string
  severity: AlertSeverity
  amount?: string
  currency?: string
  title: string
  message: string
  date?: string
  action?: AlertAction
  status: 'open'
  occurrence: number
  openedAt: string
  read: boolean
  acknowledged: boolean
  dismissed: boolean
  financialYearId?: string
}

/** One server-computed group (the overview's primary rows). */
export interface AlertGroup {
  key: string
  title: string
  count: number
  unreadCount: number
  highestSeverity: AlertSeverity
  totalAmount?: string
  currency?: string
  oldestOpenedAt?: string
  actionType?: AlertActionType
}

/** The shell badge payload. */
export interface AlertsSummary {
  count: number
  unreadCount: number
  highestSeverity: AlertSeverity | null
}

/**
 * The ONE action → route map (frontend-owned, fixed — the mobile routes).
 * users_page targets the mobile users administration (/settings/users); the
 * id-bearing document actions push the record's detail route.
 */
export function alertActionHref(action: AlertAction): Href | null {
  switch (action.type) {
    case 'sale':
      return action.id
        ? ({ pathname: '/sales/[id]', params: { id: action.id } } as Href)
        : ('/sales' as Href)
    case 'purchase':
      return action.id
        ? ({ pathname: '/purchases/[id]', params: { id: action.id } } as Href)
        : ('/purchases' as Href)
    case 'proforma':
      return action.id
        ? ({ pathname: '/proformas/[id]', params: { id: action.id } } as Href)
        : ('/proformas' as Href)
    case 'inventory':
    case 'inventory_page':
      return '/inventory' as Href
    case 'purchases_new':
      return '/purchases/new' as Href
    case 'financial_year':
    case 'financial_year_page':
      return '/financial-year' as Href
    case 'messages_page':
      return '/messages' as Href
    case 'users_page':
      return '/settings/users' as Href
    case 'sales_page':
      return '/sales' as Href
    case 'purchases_page':
      return '/purchases' as Href
    case 'proformas_page':
      return '/proformas' as Href
    default:
      return null
  }
}

/** A human fallback while the first page loads (the web's map). */
export function groupTitleFallback(groupKey: string): string {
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
