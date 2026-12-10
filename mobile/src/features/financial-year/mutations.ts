// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Financial-year lifecycle mutations (MOBILE PLATFORM BINDING) — the Go API's
 * transactional lifecycle endpoints (the RPC surface of migration 0021).
 *
 * The canonical request/response wire types, the lifecycle endpoint
 * identities/path builders and the pure close-result derivation
 * (closeFinancialYearFromBody) live in @fusion-one/core
 * (domains/financial-year/contracts.ts) and are shared with the web target;
 * this module is the Expo application's apiFetch binding layer plus the
 * app's established friendly create-error copy.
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
 *     year, and prepares the next year strictly as UPCOMING.
 *
 * The "set default financial year" feature is GONE: the store pointer moves
 * only through the open-year transition.
 */
import { ApiError, apiFetch } from '@/platform/api/client'
import {
  FINANCIAL_YEARS_PATH,
  closeFinancialYearFromBody,
  financialYearClosePath,
  financialYearOpenPath,
  type CloseFinancialYearResponse,
  type CloseFinancialYearResult,
  type CreateFinancialYearRequestBody,
  type CreateFinancialYearResponse,
  type OpenFinancialYearResult,
} from '@fusion-one/core'

/** Unknown errors → a readable message (the established toMessage helper). */
export function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Friendly English for the create RPC's overlap / Indian-FY-shape rejections;
 * any other error surfaces verbatim (the web page's exact mapping and copy).
 */
export function friendlyCreateError(err: unknown): string {
  const message = toMessage(err)
  const m = message.toLowerCase()
  if (m.includes('overlap')) return 'This range overlaps with an existing financial year.'
  if (m.includes('april') || m.includes('exactly one year') || m.includes('indian financial year')) {
    return 'A financial year must run from 1 April to 31 March and span exactly one year.'
  }
  return message
}

/**
 * Creates an UPCOMING financial year (POST /api/financial-years). Client-side
 * only the pair's basic order is checked; the server validates the Indian-FY
 * shape and overlaps authoritatively (FY_OVERLAPS → the app's friendly copy).
 */
export async function createFinancialYear(startDate: string, endDate: string): Promise<string> {
  if (!startDate || !endDate) throw new Error('Both dates required')
  if (new Date(startDate) >= new Date(endDate)) throw new Error('Start must be before end')

  try {
    const body: CreateFinancialYearRequestBody = { start_date: startDate, end_date: endDate }
    const { id } = await apiFetch<CreateFinancialYearResponse>(FINANCIAL_YEARS_PATH, {
      method: 'POST',
      body,
    })
    return id
  } catch (error) {
    if (error instanceof ApiError && error.message.includes('overlaps')) {
      throw new Error('Range overlaps with an existing year')
    }
    throw error
  }
}

/**
 * The year transition (owner-only): predecessor must be closed with a
 * closing record, the start date must have arrived, and the opening balances
 * are applied from the finalized closing record. The store's default pointer
 * moves atomically with the activation. The RPC's rejections are clear
 * English sentences — they surface verbatim.
 */
export async function openFinancialYear(fyId: string): Promise<OpenFinancialYearResult> {
  return apiFetch<OpenFinancialYearResult>(financialYearOpenPath(fyId), { method: 'POST' })
}

/**
 * Close + finalize: the readiness validations are rerun transactionally
 * inside the endpoint, the immutable closing record is persisted (account
 * balances, receivables, payables, inventory position, validation results),
 * the year is closed, and the next year is prepared strictly as UPCOMING.
 * Opening that next year is a separate, explicit operation.
 */
export async function closeFinancialYear(fyId: string): Promise<CloseFinancialYearResult> {
  const body = await apiFetch<CloseFinancialYearResponse>(financialYearClosePath(fyId), {
    method: 'POST',
  })
  return closeFinancialYearFromBody(body)
}
