// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Financial-year lifecycle mutations — the Go API's transactional
 * lifecycle endpoints (the RPC surface of migration 0021, ported).
 *
 * Every lifecycle mutation flows through the owner-checked server
 * transactions — the frontend never writes financial_years or the store
 * pointer directly (the endpoints enforce the transition rules
 * transactionally):
 *   - POST /api/financial-years (start, end) creates an UPCOMING year
 *     (Indian-FY shape validated server-side; overlapping ranges rejected
 *     with FY_OVERLAPS).
 *   - POST /api/financial-years/{id}/open is THE year transition: it
 *     verifies the start date has arrived and the predecessor is closed
 *     with an authoritative closing record, applies the opening balances
 *     derived from that record, flips the year to OPEN, and moves the
 *     store's default pointer atomically. Idempotent for an already-open
 *     year.
 *   - POST /api/financial-years/{id}/close validates readiness
 *     transactionally, persists the immutable closing record, closes the
 *     year, and prepares the next year strictly as UPCOMING (no inventory
 *     copying — devices are canonical and simply persist across the
 *     boundary).
 *   - GET /api/financial-years/{id}/closing-readiness is the shared
 *     read-only review used by both the pre-close preview and the
 *     closed-year record viewer.
 *
 * The "set default financial year" feature is GONE: the store pointer moves
 * only through the open-year transition.
 */
import { apiFetch, ApiError } from '@/platform/api/client'
import type { FinancialYear, FinancialYearStatus } from '@/features/types'

export async function createFinancialYear(startDate: string, endDate: string): Promise<string> {
  if (!startDate || !endDate) throw new Error('Both dates required')
  if (new Date(startDate) >= new Date(endDate)) throw new Error('Start must be before end')

  try {
    const { id } = await apiFetch<{ id: string }>('/api/financial-years', {
      method: 'POST',
      body: { start_date: startDate, end_date: endDate },
    })
    return id
  } catch (error) {
    // The server rejects an overlapping range with FY_OVERLAPS ("The new
    // financial year overlaps an existing one.") — keep the app's
    // established friendly copy.
    if (error instanceof ApiError && error.message.includes('overlaps')) {
      throw new Error('Range overlaps with an existing year')
    }
    throw error
  }
}

export interface OpenFinancialYearResult {
  financial_year_id: string
  status: FinancialYearStatus
  accounts_applied: number
  already_open: boolean
}

/**
 * The year transition (owner-only): predecessor must be closed with a
 * closing record, the start date must have arrived, and the opening
 * balances are applied from the finalized closing record. The store's
 * default pointer moves atomically with the activation.
 */
export async function openFinancialYear(fyId: string): Promise<OpenFinancialYearResult> {
  return apiFetch<OpenFinancialYearResult>(`/api/financial-years/${fyId}/open`, { method: 'POST' })
}

export interface CloseFinancialYearResult {
  closing_id: string
  blocking: number
  warnings: number
  info: number
  total_receivables: number
  total_payables: number
  closing_inventory_count: number
  closing_inventory_value: number
  next_financial_year_id: string
}

/**
 * Close + finalize: the readiness validations are rerun transactionally
 * inside the endpoint, the immutable closing record is persisted (account
 * balances, receivables, payables, inventory position, validation
 * results), the year is closed, and the next year is prepared strictly as
 * UPCOMING. Opening that next year is a separate, explicit operation.
 */
export async function closeFinancialYear(fyId: string): Promise<CloseFinancialYearResult> {
  const body = await apiFetch<Omit<CloseFinancialYearResult, 'next_financial_year_id'> & {
    next_financial_year_id?: string
  }>(`/api/financial-years/${fyId}/close`, { method: 'POST' })
  return { ...body, next_financial_year_id: body.next_financial_year_id ?? '' }
}

export interface ClosingFinding {
  severity: 'blocking' | 'warning' | 'info'
  code: string
  message: string
  detail?: Record<string, unknown> | null
}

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

/**
 * The readiness review (read-only, any app user). For an OPEN year it
 * returns the live validation + close eligibility; for a CLOSED year the
 * PERSISTED closing record and its findings (the closing-record viewer).
 */
export async function fetchClosingReadiness(fyId: string, signal?: AbortSignal): Promise<ClosingReadiness> {
  return apiFetch<ClosingReadiness>(`/api/financial-years/${fyId}/closing-readiness`, { signal })
}
