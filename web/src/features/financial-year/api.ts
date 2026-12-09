// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * financial-year/api.ts — the FY LIST query (WEB PLATFORM BINDING).
 *
 * Architecture: the FY list is NOT a normal-page prerequisite. It loads ONLY
 * where genuinely needed:
 *  - the Financial Year management page (lifecycle UI);
 *  - the historical-mode banner (resolves the closed year's label);
 *  - explicit historical-selection surfaces.
 *
 * Normal business pages never fetch `/api/financial-years` — Go resolves the
 * open year itself and echoes the resolved `FYContext` in every FY-scoped
 * response, so the page knows what it is showing without a prior FY discovery
 * request.
 *
 * Unified application milestone 2: the canonical wire types (FYContext,
 * PageInfo, PaginatedResponse), the FinancialYear row type, the endpoint
 * identity and fyLabel moved to @fusion-one/core (query/pagination.ts and
 * domains/financial-year/contracts.ts). This module re-exports them so
 * existing web consumer paths stay stable during the staged consumer
 * migration; the hook below is the web query binding only.
 */
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import {
  FINANCIAL_YEARS_KEY,
  FINANCIAL_YEARS_PATH,
  financialYearsFromBody,
  fyLabel,
  type FinancialYear,
  type FinancialYearsResponse,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export { fyLabel }
export type { FYContext, PageInfo, PaginatedResponse } from '@fusion-one/core'
export type { FinancialYear, FinancialYearStatus } from '@fusion-one/core'

/** Query keys for the financial-year list (the canonical key constant). */
export const fyKeys = {
  list: FINANCIAL_YEARS_KEY,
}

/**
 * useFinancialYears — the FY list. Cached (a lifecycle transition invalidates
 * it via invalidateFinancialYears). Load ONLY where the list itself is needed
 * (FY page, historical banner). Normal business pages do NOT call this.
 *
 * `enabled` gates the fetch: the historical banner passes its historical-mode
 * flag so the list is requested ONLY while the user is actually browsing a
 * closed year — never as part of normal application startup.
 */
export function useFinancialYears(enabled = true) {
  return useQuery({
    queryKey: fyKeys.list,
    staleTime: 60 * 1000,
    enabled,
    queryFn: async ({ signal }) => {
      const body = await apiFetch<FinancialYearsResponse>(FINANCIAL_YEARS_PATH, { signal })
      return financialYearsFromBody(body) as FinancialYear[]
    },
  })
}
