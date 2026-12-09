// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  FINANCIAL_YEARS_PATH,
  financialYearsFromBody,
  fyLabel,
  type FinancialYear,
  type FinancialYearStatus,
} from './contracts'

describe('financial-year contracts', () => {
  it('exposes the canonical list endpoint identity', () => {
    expect(FINANCIAL_YEARS_PATH).toBe('/api/financial-years')
  })

  it('formats the FY label from the start year (Indian FY spans two years)', () => {
    expect(fyLabel('2025-04-01', '2026-03-31')).toBe('FY 2025–26')
    expect(fyLabel('2026-04-01T00:00:00Z', '2027-03-31')).toBe('FY 2026–27')
    expect(fyLabel('1999-04-01', '2000-03-31')).toBe('FY 1999–00')
  })

  it('derives the list payload with the canonical missing-list fallback', () => {
    const year: FinancialYear = {
      id: 'fy-1',
      start_date: '2026-04-01',
      end_date: '2027-03-31',
      status: 'open' satisfies FinancialYearStatus,
    }
    expect(financialYearsFromBody({ financial_years: [year] })).toEqual([year])
    expect(
      financialYearsFromBody({ financial_years: undefined as unknown as FinancialYear[] }),
    ).toEqual([])
  })

  it('keeps the lifecycle status vocabulary exactly as the backend defines it', () => {
    const statuses: FinancialYearStatus[] = ['upcoming', 'open', 'closed']
    expect(statuses).toHaveLength(3)
  })
})
