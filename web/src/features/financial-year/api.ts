// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * financial-year/api.ts — the FY LIST query + the shared FY-context echo types.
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
 * `FYContext` + `PageInfo` are the shared wire shapes every paginated list
 * response carries (`{ items, page, fy }`).
 */
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { FinancialYear } from '@/features/types'

/** The backend's resolved-FY echo (financialyear.FYContext wire shape).
 *  Every FY-scoped list/ read response carries this so the page can label
 *  what it is showing (and derive read-only mode) without a prior FY fetch. */
export interface FYContext {
  id: string
  start_date: string
  end_date: string
  status: string
  readOnly: boolean
  /** True when this was the user's deliberate historical selection. */
  explicit?: boolean
  /** Human label e.g. "FY 2025–26". */
  label?: string
}

/** The backend's keyset pagination envelope (keyset.PageInfo wire shape). */
export interface PageInfo {
  next_cursor: string | null
  has_more: boolean
}

/** The unified paginated list response shape: `{ items, page, fy }`.
 *  Every redesigned list endpoint returns this. */
export interface PaginatedResponse<TItem> {
  items: TItem[]
  page: PageInfo
  fy: FYContext
}

/** Query keys for the financial-year list. */
export const fyKeys = {
  list: ['financial-years'] as const,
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
      const body = await apiFetch<{ financial_years: FinancialYear[] }>('/api/financial-years', { signal })
      return (body.financial_years ?? []) as FinancialYear[]
    },
  })
}

/** Format the FY label from start/end dates (matches the backend's label). */
export function fyLabel(startDate: string, _endDate: string): string {
  const s = new Date(startDate)
  const sY = s.getUTCFullYear()
  // Indian FY spans two calendar years; label as "FY 2025–26".
  const next = (sY + 1) % 100
  return `FY ${sY}–${String(next).padStart(2, '0')}`
}

export type { FinancialYear }
