// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartyDetailPage — the pending-party contract (loading-state mandate).
 *
 * The whole-page skeleton is gone: the REAL page renders from the first
 * frame — the header (back button + payment-details send), the party
 * identity card (avatar circle + name + contact line as value skeletons),
 * the REAL tab strip, and each tab's own loading state (the invoice lists
 * are FY-gated, so while the year resolves they hold skeleton rows —
 * loading, never a false "empty"). The ledger summary's '…' text slot is
 * untouched. When the party resolves the values fill and the lists render.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// ── Fixtures ─────────────────────────────────────────────────────────────────


const PARTY = { id: 'p1', name: 'Priya Verma', number: '919876543210', address: 'MG Road' }

const SALE_ROWS = [
  { id: 's1', bill_number: 'SAL-2026-27-0001', date: '2026-10-07', final_total: 35000, due: 0, status: 'active' as const },
]

// ── State-driven mocks ───────────────────────────────────────────────────────

const partyState = vi.hoisted(() => ({ data: undefined as unknown, isLoading: true, isError: false, refetch: vi.fn() }))
/** The usePartiesLedgerMap fold shape: { map, isLoading, fyEcho, query }.
 *  The real hook ALWAYS returns a Map (empty while loading). */
const ledgerMapState = vi.hoisted(() => ({
  map: new Map() as unknown,
  isLoading: true,
  fyEcho: undefined as unknown,
  query: { isSuccess: false, isLoading: true, isError: false, refetch: vi.fn() },
}))
/** Minimal infinite-query shape for the tab lists (the page's own skeleton
 *  comes from the invoice query's isLoading under the new architecture). */
const invoicesState = vi.hoisted(() => ({
  data: undefined as unknown,
  isLoading: true,
  isError: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
}))

vi.mock('@/features/parties/api', () => ({
  usePartyDetail: () => partyState,
  usePartiesLedgerMap: () => ledgerMapState,
  usePartyInvoices: () => invoicesState,
}))
vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))
vi.mock('@/components/party-documents/PartyDocumentsTab', () => ({
  PartyDocumentsTab: () => <div data-testid="documents-tab" />,
}))
vi.mock('@/components/messaging/SendPaymentDetailsButton', () => ({
  SendPaymentDetailsButton: () => <button type="button">Send Payment Details</button>,
}))

function freshClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function renderPartyDetail(tab = 'sales') {
  return render(
    <QueryClientProvider client={freshClient()}>
      <MemoryRouter initialEntries={[`/parties/p1?tab=${tab}`]}>
        <Routes>
          <Route path="/parties/:id" element={<PartyDetailPage />} />
          <Route path="/parties" element={<div data-testid="parties-list" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

import PartyDetailPage from '@/pages/parties/PartyDetailPage'

beforeEach(() => {
  vi.clearAllMocks()
  partyState.data = undefined
  partyState.isLoading = true
  partyState.isError = false
  ledgerMapState.map = new Map()
  ledgerMapState.isLoading = true
  ledgerMapState.fyEcho = undefined
  ledgerMapState.query = { isSuccess: false, isLoading: true, isError: false, refetch: vi.fn() }
  invoicesState.data = undefined
  invoicesState.isLoading = true
})

describe('PartyDetailPage — pending party + FY', () => {
  it('renders the REAL page: header, tab strip, static identity placeholders, tab-list skeleton rows', () => {
    const { container } = renderPartyDetail()

    // The real header actions.
    expect(screen.getByRole('button', { name: 'Back to Parties' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send Payment Details' })).toBeTruthy()
    // The h1 title value is a static muted "—" (a party name never shimmers).
    expect(container.querySelector('h1 .skeleton-bar')).toBeNull()
    expect(container.querySelector('h1')?.textContent).toContain('—')

    // The REAL tab strip (static UI) with the URL tab selected.
    const tabs = screen.getByRole('tablist')
    expect(tabs).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Sales' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Purchases' }).getAttribute('aria-selected')).toBe('false')
    expect(screen.getByRole('tab', { name: 'Documents' }).getAttribute('aria-selected')).toBe('false')

    // The identity card values are static "—" with the real (neutral)
    // circle geometry — no animated avatar placeholder.
    expect(container.querySelector('.skeleton-bar.rounded-full')).toBeNull()
    expect(container.querySelector('.bg-slate-100.rounded-full')).toBeTruthy()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3)

    // The ledger summary keeps its '…' text slot (one per metric tile).
    expect(screen.getAllByText('…').length).toBe(4)

    // The active tab's list holds skeleton rows (the FY gates the query) —
    // never a false empty message while it resolves.
    expect(container.querySelectorAll('tbody .skeleton-bar').length).toBeGreaterThan(0)
    expect(screen.queryByText(/No sales found for this party/)).toBeNull()
  })

  it('fills the values when the party, ledger and invoices resolve', () => {
    partyState.data = PARTY
    partyState.isLoading = false
    ledgerMapState.map = new Map([
      ['p1', { partyId: 'p1', salesTotal: 54500, salesDue: 14500, purchasesTotal: 215000, purchasesDue: 75000 }],
    ])
    ledgerMapState.isLoading = false
    ledgerMapState.query = { isSuccess: true, isLoading: false, isError: false, refetch: vi.fn() }
    invoicesState.data = { pages: [{ items: SALE_ROWS, page: { next_cursor: null, has_more: false }, fy: { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open', readOnly: false, label: 'FY 2026–27' } }], pageParams: [''] }
    invoicesState.isLoading = false

    const { container } = renderPartyDetail()

    // Identity values filled (header + card).
    expect(container.querySelector('h1 .skeleton-bar')).toBeNull()
    expect(screen.getAllByText('Priya Verma').length).toBeGreaterThan(0)
    expect(screen.getByText('P')).toBeTruthy() // the avatar initial

    // The ledger fold filled (no '…' slots left).
    expect(screen.queryByText('…')).toBeNull()
    expect(screen.getByText('54,500.00 Rs.')).toBeTruthy()

    // The tab list renders its rows (the DataTable renders the desktop
    // table and the mobile cards — both carry the row text).
    expect(screen.getAllByText('SAL-2026-27-0001').length).toBeGreaterThan(0)
    expect(container.querySelector('tbody .skeleton-bar')).toBeNull()
  })
})
