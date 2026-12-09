// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Analytics period model — the ONE shared filter state for Overview,
 * Sales, Money, Inventory and Reports (spec §10) (WEB BINDING + RE-EXPORT).
 *
 * The canonical period model — the preset vocabulary (the selectable
 * presets in UI order), the FY-clamped resolution, the presentation labels
 * and the URL codec that keeps the workspace's filter state across
 * navigation and refreshes — lives in @fusion-one/core
 * (domains/analytics/contracts.ts) and is re-exported here so existing
 * consumer paths stay stable during the staged migration.
 *
 * One derivation deliberately stays HERE: the analytics `fyLabel`. Its name
 * AND its "FY 2026–2027" convention collide with the financial-year
 * domain's canonical fyLabel (already exported from the core barrel with
 * the "FY 2026–27" backend convention), so moving it would force a rename
 * of a web-pinned symbol; the workspace itself renders the FY label
 * straight from the backend echo anyway.
 */
import type { FinancialYear } from '@fusion-one/core'

export {
  PERIOD_PRESETS,
  todayStr,
  dateOnly,
  monthEnd,
  resolvePeriod,
  isEmptyPeriod,
  formatDateLabel,
  periodLabel,
  monthLabel,
  PERIOD_PARAMS,
  decodePeriodPreset,
  encodePeriod,
} from '@fusion-one/core'
export type { AnalyticsPeriod, PeriodPreset, DateRange } from '@fusion-one/core'

/** The existing app FY label convention ("FY 2026–2027"). Kept local: the
 *  name collides with the financial-year domain's canonical core fyLabel
 *  (a different, backend-matching "FY 2026–27" convention). */
export function fyLabel(fy: Pick<FinancialYear, 'start_date' | 'end_date'> | null): string {
  if (!fy) return '—'
  const s = new Date(fy.start_date).getFullYear()
  const e = new Date(fy.end_date).getFullYear()
  return `FY ${s}\u2013${e}`
}
