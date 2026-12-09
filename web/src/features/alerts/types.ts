// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Alert model — FUSION ONE's canonical operational alert system
 * (the server owns persistence, lifecycle, grouping, counts, severity,
 * amounts and pagination; React only displays the prepared results).
 *
 * The typed action contract: the server sends actionType + optional id;
 * the FIXED map below renders the navigation. The server never sends
 * raw URLs, and React never constructs business navigation from
 * arbitrary source strings.
 */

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

/** The safe, typed source navigation. */
export interface AlertAction {
  type: AlertActionType
  id?: string
  label: string
}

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

/** The ONE action → route map (frontend-owned, fixed). */
export function alertActionRoute(action: AlertAction): string | null {
  switch (action.type) {
    case 'sale':
      return action.id ? `/sales/${action.id}` : '/sales'
    case 'purchase':
      return action.id ? `/purchases/${action.id}` : '/purchases'
    case 'proforma':
      return action.id ? `/proformas/${action.id}` : '/proformas'
    case 'inventory':
    case 'inventory_page':
      return '/inventory'
    case 'purchases_new':
      return '/purchases/new'
    case 'financial_year':
    case 'financial_year_page':
      return '/financial-year'
    case 'messages_page':
      return '/messages'
    case 'users_page':
      return '/profile'
    case 'sales_page':
      return '/sales'
    case 'purchases_page':
      return '/purchases'
    case 'proformas_page':
      return '/proformas'
    default:
      return null
  }
}

/** One server-computed group (the dropdown's primary rows). */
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
