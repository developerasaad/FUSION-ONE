// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Analytics workspace context + composite hook.
 *
 * AnalyticsLayout (the workspace's one shell) owns the shared filter state
 * (the URL-encoded period model) and provides it through this context;
 * each of the five pages consumes the SAME filter and fetches its own Go
 * analytics endpoint, so Overview / Sales / Money / Inventory / Purchase are
 * consistent by construction (spec §10: one normalized filter/query model —
 * no per-page filter implementations).
 *
 * The workspace carries ONLY the shared filter + the explicit historical FY
 * context (the URL flag) plus the active tab's resolved-FY echo: the business
 * computation lives server-side, and every page renders its endpoint's
 * response (features/analytics/api.ts). Pages derive `isReadOnly`/`fyLabel`
 * from their own response `fy` echo (NOT from a prior FY discovery fetch).
 */
import { createContext, useContext } from 'react'
import type { FYContext } from '@/features/financial-year/api'
import { resolvePeriod } from './period'
import type { AnalyticsPeriod, PeriodPreset } from './types'
import type { AnalyticsRequest } from './request'

export interface AnalyticsFilterContextValue {
  /** The resolved, FY-clamped period (authoritative from/to). */
  period: AnalyticsPeriod
  /** The canonical request descriptor (the dataset identity shared by the
   *  query keys and the request URLs — see AnalyticsRequest). Built from the
   *  URL filter state, NOT from the client-resolved bounds, so the FY echo's
   *  arrival never mints a second identity for the same request. */
  request: AnalyticsRequest
  preset: PeriodPreset
  setPreset: (preset: PeriodPreset) => void
  setCustomRange: (from: string, to: string) => void
  /** The explicit historical FY id from `?fy=`, or null for normal operation
   *  (the backend resolves the open year itself). */
  fy: string | null
  /** TRUE when the user is deliberately browsing a closed historical year. */
  isHistorical: boolean
  /** The active tab's resolved-FY echo (label + readOnly + FY bounds). Pages
   *  push their own response echo up here so the layout can label the page
   *  and clamp the period resolver without a prior FY discovery fetch. */
  fyEcho: FYContext | null
  setFYEcho: (fy: FYContext | null) => void
}

export const AnalyticsFilterContext = createContext<AnalyticsFilterContextValue | null>(null)

/** The workspace's shared filter state — must be used inside AnalyticsLayout. */
export function useAnalyticsFilters(): AnalyticsFilterContextValue {
  const ctx = useContext(AnalyticsFilterContext)
  if (!ctx) throw new Error('useAnalyticsFilters requires <AnalyticsLayout> above the analytics pages.')
  return ctx
}

export interface AnalyticsWorkspaceState {
  /** The explicit historical FY id from `?fy=`, or null for normal operation. */
  fy: string | null
  /** TRUE when the user is deliberately browsing a closed historical year. */
  isHistorical: boolean
  /** The active tab's resolved-FY echo (label + readOnly + FY bounds). */
  fyEcho: FYContext | null
  setFYEcho: (fy: FYContext | null) => void
  /** The resolved, FY-clamped period (presentation metadata). */
  period: AnalyticsPeriod
  /** The canonical request descriptor (dataset identity for the tab and
   *  register queries). */
  request: AnalyticsRequest
  preset: PeriodPreset
  setPreset: (preset: PeriodPreset) => void
  setCustomRange: (from: string, to: string) => void
  /** TRUE when the resolved period contains no possible business dates. */
  isPeriodEmpty: boolean
  today: string
}

/**
 * The composite page state — the explicit historical FY context + the active
 * tab's resolved-FY echo + the shared period filter. Pages combine the
 * canonical `request` with their own tab hook (useAnalyticsOverview /
 * useAnalyticsSales / …) to fetch and render, and derive
 * `isReadOnly`/`fyLabel` from their own response `fy` echo.
 */
export function useAnalyticsWorkspace(): AnalyticsWorkspaceState {
  const { period, request, preset, setPreset, setCustomRange, fy, isHistorical, fyEcho, setFYEcho } = useAnalyticsFilters()

  return {
    fy,
    isHistorical,
    fyEcho,
    setFYEcho,
    period,
    request,
    preset,
    setPreset,
    setCustomRange,
    isPeriodEmpty: period.from > period.to,
    today: new Date().toISOString().slice(0, 10),
  }
}

/** Re-export so pages can resolve their own sub-periods consistently. */
export { resolvePeriod }
