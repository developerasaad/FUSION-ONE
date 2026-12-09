// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Analytics domain types — the period model shared by the workspace filter,
 * the pages and the export dialog.
 *
 * The business computation (folds, metrics, registers) lives server-side
 * behind the Go analytics endpoints; the tab response shapes are typed in
 * features/analytics/api.ts.
 */

// ── Period model ────────────────────────────────────────────────────────────

/** A resolved, FY-clamped inclusive business date range (YYYY-MM-DD). */
export interface DateRange {
  from: string
  to: string
}

/**
 * The shared Analytics filter model (spec: ONE normalized filter/query model
 * reused by Overview, Sales, Money, Inventory and Purchase).
 *
 * `preset` records HOW the range was chosen; `from`/`to` are always the
 * authoritative resolved bounds (already clamped into the selected FY).
 */
export type PeriodPreset = 'fy' | 'month' | 'quarter' | 'custom'

export interface AnalyticsPeriod extends DateRange {
  preset: PeriodPreset
}
