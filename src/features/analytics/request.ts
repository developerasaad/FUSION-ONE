// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The canonical Analytics request identity — the ONE typed representation of
 * a dataset request, consumed by BOTH the query-key construction and the
 * request URL construction (features/analytics/api.ts), so equivalent
 * requests always share one cache identity. A pure module on purpose: no
 * React Query, no fetching — just the identity model the whole workspace
 * (layout, workspace context, queries) agrees on.
 *
 * Request intent vs backend-resolved metadata (the architecture rule):
 *   - 'fy' | 'month' | 'quarter' are backend-resolved presets: the actual
 *     HTTP request carries ONLY the preset (the Go resolver derives the
 *     window from the business date + selected FY). The client-resolved
 *     from/to bounds are PRESENTATION metadata — they must never enter the
 *     request identity, otherwise the FY-echo arrival (which populates the
 *     client bounds) would mint a second cache identity for the SAME
 *     request and refetch it.
 *   - 'custom' carries the user-selected from/to bounds in the request
 *     itself; the backend clamps them authoritatively (the client-side
 *     clamped display bounds stay presentation-only).
 */
import type { AnalyticsPeriod } from './types'

export interface AnalyticsRequest {
  /** The explicit historical FY id, or null (the backend resolves the open year). */
  fy: string | null
  preset: AnalyticsPeriod['preset']
  /** The requested bounds — non-empty ONLY for the custom preset. */
  from: string
  to: string
}

/**
 * Normalizes a period selection into the canonical request identity. The
 * workspace builds it from the URL filter state (the raw user intent), and
 * every query key and request URL derives from the result — one source of
 * truth, stable across FY-echo updates.
 */
export function analyticsRequest(
  fy: string | null,
  selection: Pick<AnalyticsPeriod, 'preset'> & Partial<Pick<AnalyticsPeriod, 'from' | 'to'>>,
): AnalyticsRequest {
  if (selection.preset !== 'custom') {
    return { fy, preset: selection.preset, from: '', to: '' }
  }
  return { fy, preset: 'custom', from: selection.from ?? '', to: selection.to ?? '' }
}
