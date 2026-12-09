// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Exchange page — NO document surface (final architecture).
 *
 * Exchange lists trade-in transactions with the transaction-related
 * columns only: Device / IMEI / Credit / MRP / Discount / Linked Sale /
 * Status. The DOC column, its View button and any document concept are
 * removed entirely — the underlying read is the server's trade-in
 * register endpoint, which returns exactly the transactional register
 * rows (no document concept exists in the projection at all).
 *
 * Under the backend-authoritative data architecture the register is a
 * bounded, server-paginated read (`/api/trade-ins?fy=…&limit=…` returning
 * `{ items, page, fy }`) with no FY-discovery gate — `fy` is the explicit
 * historical URL intent (null for normal operation). The register carries
 * no search parameter, so the page has no search input.
 *
 * Plus the page's IMMEDIATE loading surface: the real header renders from
 * frame 1 while the register is pending.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ExchangePage from '@/pages/exchange/ExchangePage'

// ── Mocks ────────────────────────────────────────────────────────────────────

const FY_ECHO = {
  id: 'fy-1',
  start_date: '2026-04-01',
  end_date: '2027-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2026–27',
}
const TRADE_IN_ROW = {
  id: 'ti-1',
  sale_id: 'sale-1',
  inventory_item_id: 'inv-1',
  credit_value: 5000,
  mrp: 9000,
  sales: { id: 'sale-1', bill_number: 'SAL-2026-27-0001', financial_year_id: 'fy-1' },
  inventory_items: { id: 'inv-1', status: 'sold', brand: 'Samsung', model: 'Galaxy S21', imei: '123456789012345', ram_rom: '8/128', color: 'Gray' },
}
const apiFetchMock = vi.hoisted(() => vi.fn())
const requestCapture = vi.hoisted(() => ({ path: '' as string }))

vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))
vi.mock('@/platform/api/client', () => ({
  apiFetch: apiFetchMock,
}))

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

beforeEach(() => {
  vi.clearAllMocks()
  requestCapture.path = ''
  apiFetchMock.mockImplementation(async (path: string) => {
    requestCapture.path = path
    if (path.startsWith('/api/trade-ins')) {
      return {
        items: [TRADE_IN_ROW],
        page: { next_cursor: null, has_more: false },
        fy: FY_ECHO,
      }
    }
    throw new Error(`unexpected request ${path}`)
  })
})

describe('ExchangePage — no document column or document logic', () => {
  it('renders the transaction columns only', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><ExchangePage /></MemoryRouter>
      </QueryClientProvider>,
    )

    // Rows load.
    await waitFor(() => {
      expect(screen.getAllByText('SAL-2026-27-0001').length).toBeGreaterThan(0)
    })

    // The final transaction-related columns (desktop header + mobile label
    // may both render — at least one occurrence of each must exist).
    for (const header of ['Device', 'IMEI', 'Credit', 'MRP', 'Discount', 'Linked Sale', 'Status']) {
      expect(screen.getAllByText(header).length).toBeGreaterThan(0)
    }

    // The DOC column is GONE — not hidden: no header, no View button.
    expect(screen.queryByText('Doc')).toBeNull()
    expect(screen.queryByRole('button', { name: 'View' })).toBeNull()
    expect(screen.queryByTitle('View document')).toBeNull()
    expect(screen.queryByText('…')).toBeNull()
  })

  it('the underlying read is the document-free, bounded trade-in register endpoint (no FY-discovery gate)', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><ExchangePage /></MemoryRouter>
      </QueryClientProvider>,
    )

    await waitFor(() => {
      expect(screen.getAllByText('SAL-2026-27-0001').length).toBeGreaterThan(0)
    })

    // The register endpoint for the working FY — the server's projection
    // (transactional facts + the sale/inventory embeds) carries no document
    // or party-document concept at all. Normal operation carries NO fy
    // parameter (Go resolves the open year) and the bounded page size; the
    // page never fetched /api/financial-years first.
    expect(requestCapture.path).toBe('/api/trade-ins?limit=25')
    const paths = apiFetchMock.mock.calls.map((call) => String(call[0]))
    expect(paths.some((p) => p.startsWith('/api/financial-years'))).toBe(false)
  })

  it('renders the real header while the register is pending (no page-level skeleton)', () => {
    // The register never resolves — and a FRESH query client guarantees the
    // cached register from the tests above cannot leak into this one.
    apiFetchMock.mockImplementation(() => new Promise(() => {}))
    const freshClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={freshClient}>
        <MemoryRouter><ExchangePage /></MemoryRouter>
      </QueryClientProvider>,
    )

    // Static UI is real from frame 1 — never a page-level skeleton swap.
    expect(screen.getByText('Exchange')).toBeTruthy()
    // Only the rows region waits: geometry-matched skeleton rows.
    expect(document.querySelectorAll('tbody tr').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('SAL-2026-27-0001').length).toBe(0)
  })
})
