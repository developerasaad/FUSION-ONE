// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — financial-year domain contracts (shared core).
 *
 * The canonical wire types and endpoint identities of the financial-year
 * domain. The backend resolves the open year itself and echoes the resolved
 * `FYContext` in every FY-scoped response — normal business pages never
 * fetch the FY list merely to construct a request; it loads ONLY where the
 * list itself is genuinely needed (the Financial Year management page, the
 * historical-mode banner, explicit historical-selection surfaces).
 *
 * The `FinancialYear`/`FinancialYearStatus` types moved here from
 * web/src/features/types/common.ts; `fyLabel` moved here from
 * web/src/features/financial-year/api.ts (unified application milestone 2).
 * Web re-exports keep existing consumer paths stable during the staged
 * migration.
 */

import type { FYContext } from '../../query/pagination'

/**
 * The three-state financial-year lifecycle (migration 0021):
 *  - 'upcoming': created in advance; not usable for ordinary transactions.
 *  - 'open': the single year authorized for ordinary transactions.
 *  - 'closed': finalized; read-only history (snapshot-backed).
 */
export type FinancialYearStatus = 'upcoming' | 'open' | 'closed'

/** The financial_years row shape (maps the database row). */
export interface FinancialYear {
  id: string
  start_date: string
  end_date: string
  status: FinancialYearStatus
  /** Set when the year was closed (NULL for years closed before 0021). */
  closed_at?: string | null
  /** The user who closed the year (NULL for legacy/synthesized closes). */
  closed_by?: string | null
}

/** GET /api/financial-years — the ONE list endpoint (`{ financial_years }`). */
export const FINANCIAL_YEARS_PATH = '/api/financial-years'

/** The GET /api/financial-years response body. */
export interface FinancialYearsResponse {
  financial_years: FinancialYear[]
}

/**
 * Format the FY label from start/end dates (matches the backend's label):
 * Indian FY spans two calendar years, so label as "FY 2025–26".
 * `_endDate` is deliberately part of the signature — the label derives from
 * the start year alone, exactly like the backend.
 */
export function fyLabel(startDate: string, _endDate: string): string {
  const s = new Date(startDate)
  const sY = s.getUTCFullYear()
  const next = (sY + 1) % 100
  return `FY ${sY}–${String(next).padStart(2, '0')}`
}

/**
 * Derive the list payload from the financial-years response body — the ONE
 * canonical derivation (missing list → empty array), so no consumer
 * re-implements the `?? []` fallback.
 */
export function financialYearsFromBody(body: FinancialYearsResponse): FinancialYear[] {
  return (body.financial_years ?? []) as FinancialYear[]
}

// The FYContext echo type is re-exported beside the domain it belongs to so
// domain modules can import the whole FY wire surface from one place.
export type { FYContext }
