// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Business-logic tests (spec §37 BUSINESS coverage):
 *   - inventory validation (per-field error map)
 *   - FY date clamp (forms)
 *
 * (The invoice builder/view-model derivations, the analytics/report
 * computation canon, and the account-balance fold all moved server-side
 * with the Go API cutover — the Go implementation carries its own parity
 * harnesses; the balance fold is pinned there by TestAccountBalancesSummary.)
 */
import { describe, it, expect } from 'vitest'
import { validateInventoryForm, isInventoryFormValid } from '@/features/inventory/api'
import { clampToFinancialYear } from '@/features/accounts/api'

describe('inventory validation (per-field error map)', () => {
  const base = { brand: 'B', model: 'M', imei: '123456789012345', ram_rom: '8/128', color: 'Black', purchase_price: '100', base_selling_price: '120' }
  it('accepts a valid form', () => expect(isInventoryFormValid(validateInventoryForm(base))).toBe(true))
  it('rejects IMEI shorter than 15 digits', () => expect(validateInventoryForm({ ...base, imei: '123' }).imei).toBe('IMEI must be 15 digits.'))
  it('rejects non-numeric IMEI', () => expect(validateInventoryForm({ ...base, imei: 'abcdefghijklmno' }).imei).toBe('IMEI must be 15 digits.'))
  it('rejects negative purchase price', () => expect(validateInventoryForm({ ...base, purchase_price: '-5' }).purchase_price).toBe('Enter a valid purchase price.'))
  it('rejects missing brand', () => expect(validateInventoryForm({ ...base, brand: ' ' }).brand).toBe('Brand is required.'))
  it('reports every field error at once (not first-only)', () => {
    const errors = validateInventoryForm({ ...base, imei: '123', ram_rom: '12 GB', color: '' })
    expect(errors.imei).toBe('IMEI must be 15 digits.')
    expect(errors.ram_rom).toBe('Enter RAM and storage like 12/256.')
    expect(errors.color).toBe('Color is required.')
  })
})

describe('FY date clamp (forms)', () => {
  it('clamps today into the FY range', () => {
    const fy = { start_date: '2026-04-01', end_date: '2027-03-31' }
    const today = new Date().toISOString().split('T')[0]
    const clamped = clampToFinancialYear(fy)
    expect(clamped >= fy.start_date).toBe(true)
    expect(clamped <= fy.end_date).toBe(true)
    if (today >= fy.start_date && today <= fy.end_date) expect(clamped).toBe(today)
  })
})
