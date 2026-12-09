// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import type { AnalyticsPeriod } from '../analytics/contracts'
import {
  EXPORT_PRESETS,
  type ReportExportInput,
  REPORTS,
  type ReportId,
  REPORTS_PATH,
  fyFilenameFragment,
  initialExportState,
  isEmptyExportRange,
  reportExportPath,
  reportFallbackFilename,
  reportInfo,
  resolveExportPeriod,
  slug,
} from './contracts'

const FY = { start_date: '2026-04-01', end_date: '2027-03-31' }

const INPUT: ReportExportInput = { fyId: 'fy-2026-27', preset: 'financial-year', fy: FY }

describe('reports contracts — the catalogue', () => {
  it('holds exactly the six report identities, one per Analytics surface (Inventory has two scopes)', () => {
    expect(REPORTS.map((r) => r.id)).toEqual([
      'business-summary',
      'sales-register',
      'money-register',
      'inventory-snapshot',
      'inventory-acquisitions',
      'purchase-register',
    ])
  })

  it('carries identity, naming and date semantics on every entry', () => {
    for (const info of REPORTS) {
      expect(info.title.length).toBeGreaterThan(0)
      expect(info.dialogTitle).toBe(`Export ${info.title}`)
      expect(info.filenameSlug.length).toBeGreaterThan(0)
      expect(info.description.length).toBeGreaterThan(0)
      expect(['period', 'as-of']).toContain(info.dateKind)
    }
  })

  it('dates exactly one report as-of (the inventory snapshot); the rest are period reports', () => {
    const asOf = REPORTS.filter((r) => r.dateKind === 'as-of').map((r) => r.id)
    expect(asOf).toEqual(['inventory-snapshot'])
  })

  it('looks entries up by id and rejects unknown ids', () => {
    expect(reportInfo('sales-register').title).toBe('Sales Register')
    expect(() => reportInfo('not-a-report' as ReportId)).toThrow('Unknown report: not-a-report')
  })
})

describe('reports contracts — the export endpoint identity + request construction', () => {
  it('keeps the /api/reports root identity', () => {
    expect(REPORTS_PATH).toBe('/api/reports')
  })

  it('builds the export URL with fy + preset ALWAYS present (the exact source query construction)', () => {
    expect(reportExportPath('sales-register', INPUT)).toBe(
      '/api/reports/sales-register/export?fy=fy-2026-27&preset=financial-year',
    )
    expect(reportExportPath('business-summary', { ...INPUT, preset: 'this-month' })).toBe(
      '/api/reports/business-summary/export?fy=fy-2026-27&preset=this-month',
    )
  })

  it('appends from/to ONLY for the custom preset, each only when present', () => {
    expect(
      reportExportPath('money-register', { ...INPUT, preset: 'custom', from: '2026-05-01', to: '2026-06-30' }),
    ).toBe('/api/reports/money-register/export?fy=fy-2026-27&preset=custom&from=2026-05-01&to=2026-06-30')
    // Custom with only `from` set: no `to` parameter (exactly like the source).
    expect(reportExportPath('money-register', { ...INPUT, preset: 'custom', from: '2026-05-01' })).toBe(
      '/api/reports/money-register/export?fy=fy-2026-27&preset=custom&from=2026-05-01',
    )
    // Non-custom presets NEVER carry bounds — even when the input holds them.
    expect(
      reportExportPath('money-register', { ...INPUT, preset: 'financial-year', from: '2026-05-01', to: '2026-06-30' }),
    ).toBe('/api/reports/money-register/export?fy=fy-2026-27&preset=financial-year')
  })
})

describe('reports contracts — the export-period vocabulary', () => {
  it('lists the four presets in dialog order', () => {
    expect(EXPORT_PRESETS).toEqual([
      { value: 'this-month', label: 'This Month' },
      { value: 'last-month', label: 'Last Month' },
      { value: 'financial-year', label: 'Financial Year' },
      { value: 'custom', label: 'Custom Period' },
    ])
  })

  it('financial-year resolves to the selected FY bounds verbatim', () => {
    expect(resolveExportPeriod('financial-year', FY, {}, '2026-10-09')).toEqual({
      from: '2026-04-01',
      to: '2027-03-31',
    })
  })

  it('this-month intersects the calendar month with the FY (inclusive on both ends)', () => {
    expect(resolveExportPeriod('this-month', FY, {}, '2026-10-09')).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    })
    // A month that starts before the FY does: the lower bound clamps up to
    // the FY start — an empty window is representable and flagged below.
    expect(resolveExportPeriod('this-month', FY, {}, '2026-03-15')).toEqual({
      from: '2026-04-01',
      to: '2026-03-31',
    })
  })

  it('last-month resolves the previous calendar month, crossing the year boundary when it must', () => {
    expect(resolveExportPeriod('last-month', FY, {}, '2026-10-09')).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    })
    // January's "last month" is December of the previous year.
    expect(resolveExportPeriod('last-month', FY, {}, '2027-01-15')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    })
  })

  it('custom auto-orders an inverted pair and clamps into the FY', () => {
    expect(resolveExportPeriod('custom', FY, { from: '2026-06-30', to: '2026-05-01' }, '2026-10-09')).toEqual({
      from: '2026-05-01',
      to: '2026-06-30',
    })
    // Bounds outside the FY clamp to the FY's own edges.
    expect(resolveExportPeriod('custom', FY, { from: '2020-01-01', to: '2030-12-31' }, '2026-10-09')).toEqual({
      from: '2026-04-01',
      to: '2027-03-31',
    })
    // Missing custom bounds fall back to the FY's own bounds.
    expect(resolveExportPeriod('custom', FY, {}, '2026-10-09')).toEqual({
      from: '2026-04-01',
      to: '2027-03-31',
    })
  })

  it('resolves against the wide fallback bounds when no FY is selected yet', () => {
    expect(resolveExportPeriod('financial-year', null, {}, '2026-10-09')).toEqual({
      from: '1900-01-01',
      to: '2999-12-31',
    })
  })

  it('flags the empty window (from > to) and only it', () => {
    expect(isEmptyExportRange({ from: '2026-04-01', to: '2026-03-31' })).toBe(true)
    expect(isEmptyExportRange({ from: '2026-04-01', to: '2026-04-01' })).toBe(false)
  })

  it('opens the dialog on EXACTLY the workspace period (fy → financial-year, month → this-month, else custom)', () => {
    const ws = (preset: AnalyticsPeriod['preset'], from = '2026-05-01', to = '2026-05-31'): AnalyticsPeriod => ({
      preset,
      from,
      to,
    })
    expect(initialExportState(ws('fy'))).toEqual({
      preset: 'financial-year',
      custom: { from: '2026-05-01', to: '2026-05-31' },
    })
    expect(initialExportState(ws('month'))).toEqual({
      preset: 'this-month',
      custom: { from: '2026-05-01', to: '2026-05-31' },
    })
    expect(initialExportState(ws('quarter'))).toEqual({
      preset: 'custom',
      custom: { from: '2026-05-01', to: '2026-05-31' },
    })
  })
})

describe('reports contracts — the filename derivations', () => {
  it('sanitizes labels for filenames', () => {
    expect(slug('Sales Register')).toBe('Sales-Register')
    expect(slug('  Money — Register!! ')).toBe('Money-Register')
    expect(slug('---')).toBe('')
  })

  it('derives the FY fragment from the FY own start/end years', () => {
    expect(fyFilenameFragment(FY)).toBe('FY2026-2027')
    expect(fyFilenameFragment(null)).toBe('FY-')
  })

  it('builds the period-report fallback filename from the slug + FY fragment', () => {
    expect(reportFallbackFilename(INPUT, 'sales-register')).toBe('Sales_Register_FY2026-2027.xlsx')
  })

  it('builds the snapshot fallback filename from the As of date (explicit, then today)', () => {
    expect(reportFallbackFilename(INPUT, 'inventory-snapshot', '2026-10-09T12:00:00Z')).toBe(
      'Inventory_Snapshot_2026-10-09.xlsx',
    )
    const today = reportFallbackFilename(INPUT, 'inventory-snapshot')
    expect(today).toMatch(/^Inventory_Snapshot_\d{4}-\d{2}-\d{2}\.xlsx$/)
  })
})
