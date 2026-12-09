// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The canonical Analytics request identity (WEB PATH-STABILITY RE-EXPORT).
 *
 * The ONE typed representation of a dataset request — consumed by BOTH the
 * query-key construction and the request URL construction
 * (features/analytics/api.ts), so equivalent requests always share one
 * cache identity — lives in @fusion-one/core (domains/analytics/
 * contracts.ts, imported as `analyticsRequest`). It is re-exported here so
 * existing consumer paths stay stable during the staged migration.
 *
 * Request intent vs backend-resolved metadata (the architecture rule — see
 * the core contracts for the full contract):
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
export { analyticsRequest } from '@fusion-one/core'
export type { AnalyticsRequest } from '@fusion-one/core'
