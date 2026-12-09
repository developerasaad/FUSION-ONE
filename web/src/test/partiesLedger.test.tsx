// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Parties ledger — the server-side dues projection (R5) under the
 * backend-authoritative data architecture.
 *
 * These tests pin the client contract of the centralized ledger:
 *   - usePartiesLedger requests ONE scoped endpoint
 *     (`GET /api/parties/ledger`) — never the full unscoped
 *     /api/sales + /api/purchases lists the old client-side fold needed;
 *   - an explicit historical `fy` rides the URL; `fy = null` (normal
 *     operation) sends NO fy parameter — the backend resolves the open year
 *     itself. There is NO FY-discovery gate: the request fires immediately;
 *   - usePartiesLedgerMap folds the paginated rows into the per-party
 *     four-number totals keyed by party id (the detail-page summary reads
 *     it) and surfaces the backend's resolved-FY echo;
 *   - the party detail invoice tabs request the PARTY-SCOPED lists
 *     (`?fy=…&party_id=…`), order rows date/bill desc and page with the
 *     exact count.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { usePartiesLedger, usePartiesLedgerMap, usePartyInvoices } from '@/features/parties/api'

const apiFetchMock = vi.hoisted(() => vi.fn())

vi.mock('@/platform/api/client', () => ({
  apiFetch: apiFetchMock,
}))

const FY_ECHO = {
  id: 'fy-1',
  start_date: '2026-04-01',
  end_date: '2027-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2026–27',
}

const LEDGER = [
  { party_id: 'party-1', sales_total: 12000, sales_due: 2500, purchases_total: 8000, purchases_due: 0 },
  { party_id: 'party-2', sales_total: 0, sales_due: 0, purchases_total: 3000, purchases_due: 400 },
]

function freshQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function renderLedgerHook<T>(fn: () => T) {
  const client = freshQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(fn, { wrapper })
}

beforeEach(() => {
  apiFetchMock.mockReset()
})

describe('usePartiesLedger — the server-side fold', () => {
  it('sends the explicit historical fy on ONE scoped ledger request — never the unscoped sales/purchases lists', async () => {
    apiFetchMock.mockResolvedValue({
      items: LEDGER,
      page: { next_cursor: null, has_more: false },
      fy: FY_ECHO,
    })
    const { result } = renderLedgerHook(() => usePartiesLedger('fy-1'))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock.mock.calls[0][0]).toBe('/api/parties/ledger?fy=fy-1&limit=25')
    const paths = apiFetchMock.mock.calls.map(call => String(call[0]))
    expect(paths.some(p => p.startsWith('/api/sales'))).toBe(false)
    expect(paths.some(p => p.startsWith('/api/purchases'))).toBe(false)
  })

  it('normal operation (fy = null) fires IMMEDIATELY without an fy parameter — no FY-discovery gate', async () => {
    // The backend-authoritative contract: the request carries no `fy` and
    // Go resolves the single open year itself. The hook is never gated on a
    // prior /api/financial-years discovery.
    apiFetchMock.mockResolvedValue({
      items: LEDGER,
      page: { next_cursor: null, has_more: false },
      fy: FY_ECHO,
    })
    const { result } = renderLedgerHook(() => usePartiesLedger(null))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock.mock.calls[0][0]).toBe('/api/parties/ledger?limit=25')
  })
})

describe('usePartiesLedgerMap — the per-party totals fold', () => {
  it('folds the paginated ledger rows into per-party four-number totals keyed by party id + surfaces the FY echo', async () => {
    apiFetchMock.mockResolvedValue({
      items: LEDGER,
      page: { next_cursor: null, has_more: false },
      fy: FY_ECHO,
    })
    const { result } = renderLedgerHook(() => usePartiesLedgerMap('fy-1'))
    await waitFor(() => expect(result.current.query.isSuccess).toBe(true))
    const totals = result.current.map
    expect(totals.size).toBe(2)
    expect(totals.get('party-1')).toEqual({
      partyId: 'party-1',
      salesTotal: 12000,
      salesDue: 2500,
      purchasesTotal: 8000,
      purchasesDue: 0,
    })
    expect(totals.get('party-2')).toEqual({
      partyId: 'party-2',
      salesTotal: 0,
      salesDue: 0,
      purchasesTotal: 3000,
      purchasesDue: 400,
    })
    expect(result.current.fyEcho).toEqual(FY_ECHO)
  })
})

describe('usePartyInvoices — the party detail tabs', () => {
  it('requests the party-scoped, FY-scoped sales list as ONE bounded server page', async () => {
    // The backend owns the ordering (date desc, bill_number desc) and the
    // exact page boundary; the client renders the canonical
    // { items, page, fy } response verbatim — no re-sort, no in-memory cache.
    apiFetchMock.mockResolvedValue({
      items: [
        { id: 's2', bill_number: 'SAL-3', date: '2026-06-01', final_total: 200, due: 0, status: 'active' },
        { id: 's3', bill_number: 'SAL-2', date: '2026-06-01', final_total: 300, due: 30, status: 'cancelled' },
        { id: 's1', bill_number: 'SAL-1', date: '2026-05-02', final_total: 100, due: 10, status: 'active' },
      ],
      page: { next_cursor: null, has_more: false },
      fy: FY_ECHO,
    })
    const { result } = renderLedgerHook(() => usePartyInvoices('sales', 'party-9', 'fy-1', true))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock.mock.calls[0][0]).toBe('/api/sales?fy=fy-1&party_id=party-9&limit=10')
    const page = result.current.data!.pages[0]
    expect(page.items.map((r: { id: string }) => r.id)).toEqual(['s2', 's3', 's1'])
    expect(page.items[0]).toEqual({ id: 's2', bill_number: 'SAL-3', date: '2026-06-01', final_total: 200, due: 0, status: 'active' })
    expect(page.page.has_more).toBe(false)
    expect(page.fy).toEqual(FY_ECHO)
  })

  it('requests the purchases variant for the purchases tab', async () => {
    apiFetchMock.mockResolvedValue({
      items: [{ id: 'p1', bill_number: 'PUR-1', date: '2026-07-01', total: 500, due: 50, status: 'active' }],
      page: { next_cursor: null, has_more: false },
      fy: FY_ECHO,
    })
    const { result } = renderLedgerHook(() => usePartyInvoices('purchases', 'party-9', 'fy-1', true))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock.mock.calls[0][0]).toBe('/api/purchases?fy=fy-1&party_id=party-9&limit=10')
    const page = result.current.data!.pages[0]
    expect(page.items[0]).toEqual({ id: 'p1', bill_number: 'PUR-1', date: '2026-07-01', total: 500, due: 50, status: 'active' })
    expect(page.page.has_more).toBe(false)
  })

  it('stays idle while the inactive tab is disabled (no request)', () => {
    const { result } = renderLedgerHook(() => usePartyInvoices('sales', 'party-9', 'fy-1', false))
    expect(result.current.fetchStatus).toBe('idle')
    expect(apiFetchMock).not.toHaveBeenCalled()
  })
})
