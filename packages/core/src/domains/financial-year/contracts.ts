// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — financial-year domain contracts (shared core).
 *
 * The canonical wire types and endpoint identities of the financial-year
 * domain: the list read (the backend resolves the open year itself and
 * echoes the resolved `FYContext` in every FY-scoped response — normal
 * business pages never fetch the FY list merely to construct a request; it
 * loads ONLY where the list itself is genuinely needed: the Financial Year
 * management page, the historical-mode banner, explicit
 * historical-selection surfaces) AND the LIFECYCLE operations (the RPC
 * surface of migration 0021: create an upcoming year, open, close, and the
 * shared closing-readiness review).
 *
 * Every lifecycle mutation flows through the owner-checked server
 * transactions — no application target writes financial_years or the store
 * pointer directly; the endpoints enforce the transition rules
 * transactionally. The "set default financial year" feature is GONE: the
 * store pointer moves only through the open-year transition.
 *
 * The `FinancialYear`/`FinancialYearStatus` types moved here from
 * web/src/features/types/common.ts; `fyLabel` and the list derivation moved
 * here from web/src/features/financial-year/api.ts (unified application
 * milestone 2); the lifecycle wire surface (create-upcoming/open/close
 * bodies, the closing-readiness response, the lifecycle endpoint identities)
 * moved here from web/src/features/financial-year/mutations.ts (batch 4c).
 * Web re-exports keep existing consumer paths stable during the staged
 * migration; the web module keeps only the apiFetch bindings and its
 * friendly create-error copy.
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

/** GET (list) / POST (create an upcoming year) — the ONE list endpoint
 *  identity (`{ financial_years }` on GET; the create-upcoming request on
 *  POST — the same base path, distinguished by method). */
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

// ── Lifecycle operations (the migration 0021 RPC surface) ───────────────────

/**
 * The POST /api/financial-years request body — creates an UPCOMING year
 * (Indian-FY shape validated server-side; overlapping ranges rejected with
 * FY_OVERLAPS). The SAME endpoint identity as the GET list read above.
 */
export interface CreateFinancialYearRequestBody {
  start_date: string
  end_date: string
}

/** The POST /api/financial-years response body. */
export interface CreateFinancialYearResponse {
  id: string
}

/**
 * The POST /api/financial-years/{id}/open response body — THE year
 * transition: the endpoint verifies the start date has arrived and the
 * predecessor is closed with an authoritative closing record, applies the
 * opening balances derived from that record, flips the year to OPEN, and
 * moves the store's default pointer atomically. Idempotent for an
 * already-open year.
 */
export interface OpenFinancialYearResult {
  financial_year_id: string
  status: FinancialYearStatus
  accounts_applied: number
  already_open: boolean
}

/**
 * The POST /api/financial-years/{id}/close response body — close +
 * finalize: the readiness validations rerun transactionally inside the
 * endpoint, the immutable closing record is persisted (account balances,
 * receivables, payables, inventory position, validation results), the year
 * is closed, and the next year is prepared strictly as UPCOMING. Opening
 * that next year is a separate, explicit operation. The next year's id is
 * OPTIONAL on the wire (a synthesized close may not name one).
 */
export interface CloseFinancialYearResponse {
  closing_id: string
  blocking: number
  warnings: number
  info: number
  total_receivables: number
  total_payables: number
  closing_inventory_count: number
  closing_inventory_value: number
  next_financial_year_id?: string
}

/**
 * The application's close result — the established shape the close summary
 * renders (a missing `next_financial_year_id` settles to the empty string
 * through `closeFinancialYearFromBody`).
 */
export interface CloseFinancialYearResult extends CloseFinancialYearResponse {
  next_financial_year_id: string
}

/** One closing-readiness validation finding. */
export interface ClosingFinding {
  severity: 'blocking' | 'warning' | 'info'
  code: string
  message: string
  detail?: Record<string, unknown> | null
}

/** The persisted closing record's summary (the closed-year viewer's
 *  shape — the immutable snapshot close_financial_year persisted). */
export interface ClosingRecordSummary {
  id: string
  financial_year_id: string
  closed_at: string
  closed_by: string | null
  total_receivables: number
  total_payables: number
  closing_inventory_count: number
  closing_inventory_value: number
  blocking_error_count: number
  warning_count: number
  info_count: number
  sale_counter: number
  purchase_counter: number
  proforma_counter: number
  synthesized: boolean
}

/**
 * The GET /api/financial-years/{id}/closing-readiness response body — the
 * shared read-only review used by both the pre-close preview and the
 * closed-year record viewer: 'open' is the LIVE validation + close
 * eligibility of an open year; 'closed' is the PERSISTED closing record and
 * its findings.
 */
export interface ClosingReadiness {
  fy: Pick<FinancialYear, 'id' | 'start_date' | 'end_date' | 'status'>
  /** 'open' — live review of an open year; 'closed' — the persisted record. */
  status: 'open' | 'closed'
  can_close: boolean
  close_blocked_reason?: string | null
  findings: ClosingFinding[]
  summary?: { blocking: number; warnings: number; info: number }
  business_date?: string
  closing_record?: ClosingRecordSummary | null
}

// ── Lifecycle endpoint identities ───────────────────────────────────────────

/**
 * Build the year-transition request URL — POST
 * /api/financial-years/{id}/open (open an UPCOMING year once its start date
 * has arrived and the predecessor's authoritative closing record exists).
 */
export function financialYearOpenPath(fyId: string): string {
  return `${FINANCIAL_YEARS_PATH}/${fyId}/open`
}

/** POST — close + finalize a year (persists the immutable closing record
 *  and prepares the next year strictly as UPCOMING). */
export function financialYearClosePath(fyId: string): string {
  return `${FINANCIAL_YEARS_PATH}/${fyId}/close`
}

/** GET — the closing-readiness review (the shared read-only pre-close
 *  preview / closed-year record viewer; any app user). */
export function financialYearClosingReadinessPath(fyId: string): string {
  return `${FINANCIAL_YEARS_PATH}/${fyId}/closing-readiness`
}

// ── Pure lifecycle derivations ──────────────────────────────────────────────

/**
 * Derive the application's close result from the close response body — the
 * ONE canonical derivation (a missing `next_financial_year_id` settles to
 * the empty string), so no application target re-implements the `?? ''`
 * boundary.
 */
export function closeFinancialYearFromBody(body: CloseFinancialYearResponse): CloseFinancialYearResult {
  return { ...body, next_financial_year_id: body.next_financial_year_id ?? '' }
}

// The FYContext echo type is re-exported beside the domain it belongs to so
// domain modules can import the whole FY wire surface from one place.
export type { FYContext }
