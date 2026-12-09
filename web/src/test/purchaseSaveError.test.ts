// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Purchase save error translation — the mutation-layer mapping that keeps
 * KNOWN business validation specific and everything else generic.
 *
 * The Go API raises its business validations as request/rejection errors
 * whose envelope message is plain business language (the create_purchase
 * RPC contract, carried over). The mapping (features/purchases/mutations.ts,
 * same pattern as display-name.ts):
 *
 *   business validation (P0001 /
 *   any 4xx envelope message) → its message, verbatim (user-facing)
 *   network-ish failure        → a clean reachability message
 *   anything else (internal
 *   server error, jargon)      → 'Failed to save purchase.'
 *
 * This pins the historical finding where the page's
 * `err instanceof Error ? err.message : 'Failed to save purchase.'` guard
 * collapsed the transport's plain-object error into the generic message
 * even for clean business rejections like a duplicate IMEI.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { apiFetchMock, ApiErrorMock } = vi.hoisted(() => {
  /** The canonical backend error as the mutation layer sees it. */
  class ApiErrorMock extends Error {
    code: string
    status: number
    requestId: string | null
    constructor(message: string, code: string, status: number, requestId: string | null) {
      super(message)
      this.code = code
      this.status = status
      this.requestId = requestId
    }
  }
  return { apiFetchMock: vi.fn(), ApiErrorMock }
})

vi.mock('@/platform/api/client', () => ({
  apiFetch: apiFetchMock,
  ApiError: ApiErrorMock,
}))

import { createPurchase } from '@/features/purchases/mutations'

const PARAMS = {
  partyId: 'party-1',
  date: '2027-04-05',
  items: [
    { brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', purchase_price: '50000', base_selling_price: '55000' },
  ],
  total: 50000,
  paid: 1000,
  due: 49000,
  bankAccountId: 'bank-1',
  paymentModeId: 'mode-1',
  financialYear: { id: 'fy-1', start_date: '2027-04-01', end_date: '2028-03-31', status: 'open' },
} as Parameters<typeof createPurchase>[0]

beforeEach(() => {
  apiFetchMock.mockReset()
})

describe('createPurchase — error translation', () => {
  it('passes a P0001 business validation message through verbatim', async () => {
    apiFetchMock.mockRejectedValue(
      new ApiErrorMock('IMEI 123456789012345 is already in stock in the database.', 'P0001', 400, null),
    )

    await expect(createPurchase(PARAMS)).rejects.toThrow(
      'IMEI 123456789012345 is already in stock in the database.',
    )
  })

  it('passes every server business validation through (RAM/ROM, date, paid>total)', async () => {
    const cases = [
      'RAM/ROM is required on item 1',
      'Date must be within the financial year (2027-04-01 to 2028-03-31)',
      'Paid amount cannot exceed the purchase total',
      'IMEI on item 1 is invalid: it must be exactly 15 digits',
    ]
    for (const message of cases) {
      apiFetchMock.mockRejectedValue(new ApiErrorMock(message, 'REQUEST_INVALID', 400, null))
      await expect(createPurchase(PARAMS)).rejects.toThrow(message)
    }
  })

  it('collapses an internal server error (constraint jargon) to the generic save failure', async () => {
    apiFetchMock.mockRejectedValue(
      new ApiErrorMock(
        'duplicate key value violates unique constraint "idx_unique_imei_in_stock"',
        '23505',
        500,
        null,
      ),
    )

    await expect(createPurchase(PARAMS)).rejects.toThrow('Failed to save purchase.')
  })

  it('maps a network-style failure to the reachability message', async () => {
    apiFetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    await expect(createPurchase(PARAMS)).rejects.toThrow(
      'Could not reach the server. Check your connection and try again.',
    )
  })

  it('succeeds untouched when the API succeeds', async () => {
    apiFetchMock.mockResolvedValue({ purchase_id: 'purp-1', bill_number: 'PUR-2027-28-0001' })

    await expect(createPurchase(PARAMS)).resolves.toEqual({
      purchaseId: 'purp-1',
      billNumber: 'PUR-2027-28-0001',
    })
    expect(apiFetchMock).toHaveBeenCalledWith('/api/purchases', expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({ party_id: 'party-1' }),
    }))
  })
})
