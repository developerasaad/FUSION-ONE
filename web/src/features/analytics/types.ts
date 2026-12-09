// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Analytics domain types — the period model shared by the workspace filter,
 * the pages and the export dialog (WEB PATH-STABILITY RE-EXPORT).
 *
 * The canonical period vocabulary (the intent-carrying request shapes) is
 * defined in @fusion-one/core (domains/analytics/contracts.ts) and is
 * re-exported here so existing consumer paths stay stable during the staged
 * migration:
 *
 *   - `DateRange` / `AnalyticsPeriod` / `PeriodPreset` — the ONE shared
 *     filter model every Analytics surface consumes;
 *   - the business computation (folds, metrics, registers) lives
 *     server-side behind the Go analytics endpoints; the tab response
 *     shapes are typed in features/analytics/api.ts (also re-exported from
 *     the core).
 */
export type { AnalyticsPeriod, DateRange, PeriodPreset } from '@fusion-one/core'
