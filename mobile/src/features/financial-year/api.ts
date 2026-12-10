// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * financial-year/api.ts — the FY LIST + closing-readiness reads (MOBILE
 * PLATFORM BINDING).
 *
 * Architecture (the backend-authoritative data architecture): the FY list is
 * NOT a normal-page prerequisite. It loads ONLY where genuinely needed —
 * the Financial Year management screen (lifecycle UI), the historical-mode
 * context/banner (resolves the closed year's row), and explicit
 * historical-selection surfaces. Normal business surfaces never fetch
 * /api/financial-years: the Go API resolves the single open year itself and
 * echoes the resolved `FYContext` in every FY-scoped response.
 *
 * The wire types (FinancialYear, FinancialYearsResponse), the endpoint
 * identity (FINANCIAL_YEARS_PATH), the list derivation
 * (financialYearsFromBody) and the canonical FY label (fyLabel) live in
 * @fusion-one/core and are shared with the web target; the hooks below are
 * the Expo application's TanStack bindings only — the same cache identities
 * the web binding keeps (['financial-years'] for the list, the ['closing']
 * family for the readiness review).
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  CLOSING_KEY,
  FINANCIAL_YEARS_KEY,
  FINANCIAL_YEARS_PATH,
  financialYearClosingReadinessPath,
  financialYearsFromBody,
  type ClosingReadiness,
  type FinancialYear,
  type FinancialYearsResponse,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core).
export {
  fyLabel,
} from '@fusion-one/core'
export type {
  ClosingFinding,
  ClosingReadiness,
  ClosingRecordSummary,
  FinancialYear,
  FinancialYearStatus,
} from '@fusion-one/core'

/** The FY-list cache identity — the canonical ['financial-years'] family. */
export const fyKeys = {
  list: FINANCIAL_YEARS_KEY,
  /** One year's closing-readiness review (['closing','readiness',id] — the
   *  same family the web readiness/closing-record dialogs key). */
  readiness: (fyId: string) => [...CLOSING_KEY, 'readiness', fyId] as const,
}

/**
 * useFinancialYears — the FY list. Cached (a lifecycle transition invalidates
 * it through invalidateFinancialYears). Load ONLY where the list itself is
 * genuinely needed: the Financial Year management screen, the historical-mode
 * context + banner. Normal business surfaces do NOT call this.
 *
 * `enabled` gates the fetch: the historical-mode context passes its
 * historical flag so the list is requested ONLY while the user is actually
 * browsing a closed year — never as part of normal application startup
 * (exactly the web banner's gate).
 */
export function useFinancialYears(enabled = true) {
  return useQuery({
    queryKey: fyKeys.list,
    staleTime: 60 * 1000,
    enabled,
    queryFn: async ({ signal }): Promise<FinancialYear[]> => {
      const body = await apiFetch<FinancialYearsResponse>(FINANCIAL_YEARS_PATH, { signal })
      return financialYearsFromBody(body)
    },
  })
}

/**
 * useClosingReadiness — the shared read-only review behind BOTH the pre-close
 * preview (an OPEN year: live validation + close eligibility) and the
 * closed-year record viewer (a CLOSED year: the persisted closing record and
 * its findings). Any app user may read it; writes flow through the owner-
 * checked lifecycle mutations.
 */
export function useClosingReadiness(fyId: string | null) {
  return useQuery({
    queryKey: fyKeys.readiness(fyId ?? ''),
    enabled: fyId != null,
    queryFn: ({ signal }) =>
      apiFetch<ClosingReadiness>(financialYearClosingReadinessPath(fyId ?? ''), { signal }),
  })
}
