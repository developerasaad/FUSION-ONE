// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  FINANCIAL_YEARS_PATH,
  closeFinancialYearFromBody,
  financialYearClosePath,
  financialYearClosingReadinessPath,
  financialYearOpenPath,
  financialYearsFromBody,
  fyLabel,
  type CloseFinancialYearResponse,
  type CloseFinancialYearResult,
  type ClosingFinding,
  type ClosingReadiness,
  type ClosingRecordSummary,
  type CreateFinancialYearRequestBody,
  type CreateFinancialYearResponse,
  type FinancialYear,
  type FinancialYearStatus,
  type OpenFinancialYearResult,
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

describe('financial-year contracts — lifecycle endpoint identities', () => {
  it('builds the open/close/closing-readiness request URLs exactly like the inline construction', () => {
    expect(financialYearOpenPath('fy-1')).toBe('/api/financial-years/fy-1/open')
    expect(financialYearClosePath('fy-1')).toBe('/api/financial-years/fy-1/close')
    expect(financialYearClosingReadinessPath('fy-1')).toBe('/api/financial-years/fy-1/closing-readiness')
    // The create-upcoming POST reuses the ONE list endpoint identity.
    expect(FINANCIAL_YEARS_PATH).toBe('/api/financial-years')
  })
})

describe('financial-year contracts — lifecycle request and response types', () => {
  it('accepts the create-upcoming request body and response', () => {
    const body: CreateFinancialYearRequestBody = {
      start_date: '2027-04-01',
      end_date: '2028-03-31',
    }
    const created: CreateFinancialYearResponse = { id: 'fy-2' }
    expect(body).toEqual({ start_date: '2027-04-01', end_date: '2028-03-31' })
    expect(created.id).toBe('fy-2')
  })

  it('accepts the open-result shape the transition returns', () => {
    const result: OpenFinancialYearResult = {
      financial_year_id: 'fy-arrived',
      status: 'open',
      accounts_applied: 7,
      already_open: false,
    }
    expect(result.status).toBe('open')
    expect(result.already_open).toBe(false)
  })

  it('accepts the close response body (the next year id is optional on the wire)', () => {
    const body: CloseFinancialYearResponse = {
      closing_id: 'cl-1',
      blocking: 0,
      warnings: 1,
      info: 2,
      total_receivables: 12000,
      total_payables: 0,
      closing_inventory_count: 8,
      closing_inventory_value: 210000,
      next_financial_year_id: 'fy-3',
    }
    const synthesized: CloseFinancialYearResponse = {
      ...body,
      next_financial_year_id: undefined,
    }
    expect(body.next_financial_year_id).toBe('fy-3')
    expect(synthesized.next_financial_year_id).toBeUndefined()
  })
})

describe('financial-year contracts — the close-result derivation', () => {
  it('keeps a present next_financial_year_id through the derivation', () => {
    const result: CloseFinancialYearResult = closeFinancialYearFromBody({
      closing_id: 'cl-1',
      blocking: 0,
      warnings: 1,
      info: 2,
      total_receivables: 12000,
      total_payables: 0,
      closing_inventory_count: 8,
      closing_inventory_value: 210000,
      next_financial_year_id: 'fy-3',
    })
    expect(result.next_financial_year_id).toBe('fy-3')
    expect(result.closing_id).toBe('cl-1')
  })

  it('settles a missing next_financial_year_id to the empty string at the boundary', () => {
    const result = closeFinancialYearFromBody({
      closing_id: 'cl-9',
      blocking: 0,
      warnings: 0,
      info: 0,
      total_receivables: 0,
      total_payables: 0,
      closing_inventory_count: 0,
      closing_inventory_value: 0,
      next_financial_year_id: undefined,
    })
    expect(result.next_financial_year_id).toBe('')
  })
})

describe('financial-year contracts — the closing-readiness review shape', () => {
  it('accepts the live open-year review (findings + eligibility + summary)', () => {
    const finding: ClosingFinding = {
      severity: 'blocking',
      code: 'END_DATE_NOT_PASSED',
      message: 'The end date has not passed yet',
      detail: null,
    }
    const blocked: ClosingReadiness = {
      fy: { id: 'fy-open', start_date: '2027-04-01', end_date: '2028-03-31', status: 'open' },
      status: 'open',
      can_close: false,
      close_blocked_reason: 'This financial year ends on 2028-03-31 — it cannot be closed before the end date has passed',
      findings: [finding],
      summary: { blocking: 1, warnings: 0, info: 0 },
      business_date: '2027-06-01',
    }
    expect(blocked.can_close).toBe(false)
    expect(blocked.findings[0].severity).toBe('blocking')
    expect(blocked.status).toBe('open')
  })

  it('accepts the persisted closed-year record (the closed viewer shape)', () => {
    const record: ClosingRecordSummary = {
      id: 'cl-1',
      financial_year_id: 'fy-closed',
      closed_at: '2026-10-12T18:33:00+05:30',
      closed_by: 'user-1',
      total_receivables: 12000,
      total_payables: 3000,
      closing_inventory_count: 8,
      closing_inventory_value: 210000,
      blocking_error_count: 0,
      warning_count: 1,
      info_count: 2,
      sale_counter: 40,
      purchase_counter: 12,
      proforma_counter: 5,
      synthesized: false,
    }
    const readiness: ClosingReadiness = {
      fy: { id: 'fy-closed', start_date: '2025-04-01', end_date: '2026-03-31', status: 'closed' },
      status: 'closed',
      can_close: false,
      findings: [],
      closing_record: record,
    }
    expect(readiness.status).toBe('closed')
    expect(readiness.closing_record?.synthesized).toBe(false)
    expect(readiness.closing_record?.warning_count).toBe(1)
  })
})
