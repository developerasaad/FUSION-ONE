// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * analytics/workspace.ts — the Analytics workspace's shared vocabulary (the
 * mobile counterpart of the web target's workspace context): the five-tab
 * identity (titles + descriptions — the web SECTION_META copy verbatim),
 * the tab-props contract every tab surface consumes (the canonical request
 * descriptor, the resolved-FY echo push-up, the empty-period flag) and the
 * section→report map the shared ExportSheet resolves its report from.
 *
 * The workspace screen owns the shared filter state (the period preset +
 * custom bounds + the explicit historical FY context); each tab consumes
 * the SAME request and fetches its own Go analytics endpoint, so Overview /
 * Sales / Money / Inventory / Purchase are consistent by construction
 * (spec §10: one normalized filter/query model — no per-tab filter
 * implementations).
 */
import type { ReportId } from '@fusion-one/core'
import type { FYContext } from '@fusion-one/core'
import type { AnalyticsRequest, AnalyticsTab } from '@fusion-one/core'

/** The five Analytics sections (one tab per surface). */
export type AnalyticsSection = AnalyticsTab

/** The active tab's identity — its header title and description (the web copy). */
export const SECTION_META: Record<AnalyticsSection, { title: string; description: string }> = {
  overview: {
    title: 'Overview',
    description: 'How is my business doing? A period view of sales, purchases and payments beside current balances.',
  },
  sales: {
    title: 'Sales',
    description: 'What am I selling and where is sales performance coming from?',
  },
  money: {
    title: 'Money',
    description: 'Where is money coming from, where is it going, and what remains due?',
  },
  inventory: {
    title: 'Inventory',
    description: 'What stock do I have, what is it worth, and what is becoming a problem?',
  },
  purchase: {
    title: 'Purchase',
    description: 'Understand supplier purchases, purchase costs, and outstanding amounts.',
  },
}

/** The report each section exports (Inventory chooses its scope in-sheet). */
export const SECTION_REPORTS: Record<AnalyticsSection, ReportId> = {
  overview: 'business-summary',
  sales: 'sales-register',
  money: 'money-register',
  inventory: 'inventory-snapshot',
  purchase: 'purchase-register',
}

/**
 * The tab-props contract — what the workspace passes to every tab surface.
 * The tab combines the canonical `request` with its own tab hook, renders
 * its endpoint's response, and pushes its resolved-FY echo up so the
 * workspace can label itself and clamp the period resolver — without a
 * prior /api/financial-years discovery fetch (the backend-authoritative
 * data architecture).
 */
export interface AnalyticsTabProps {
  /** The canonical request descriptor (tab + period identity). */
  request: AnalyticsRequest
  /** The tab pushes its response's resolved-FY echo up to the workspace. */
  onFyEcho: (fy: FYContext | null) => void
  /** TRUE when the resolved period contains no possible business dates. */
  isPeriodEmpty: boolean
}
