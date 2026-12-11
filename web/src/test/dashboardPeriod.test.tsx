// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Dashboard period-selector contract (§ period refinement):
 *
 *   - Financial Year is the default in current operational mode.
 *   - "This Month" and "Financial Year" are the user-facing labels; the
 *     backend identifiers stay `month` | `fy`.
 *   - The user's selection remains stable through loading, invalidation,
 *     background refresh and tab switching — an empty dataset NEVER
 *     auto-switches the period.
 *   - The empty Business Activity state's "View Financial Year" action
 *     updates the page's SHARED period selection (never a second state).
 *   - Historical mode retains its whole-FY scope with no selector.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import DashboardPage from '@/pages/dashboard/DashboardPage'
import type {
  DashboardSummary,
  DashboardBusinessActivity,
  DashboardPaymentOverview,
  DashboardStockOverview,
  DashboardRecentActivity,
} from '@/features/dashboard/api'

const fetchMock = vi.hoisted(() => vi.fn())

vi.mock('@/platform/api/client', () => ({
  apiFetch: (url: string) => fetchMock(url),
}))

const OPEN_FY_ECHO = {
  id: 'fy-1',
  start_date: '2027-04-01',
  end_date: '2028-03-31',
  status: 'open',
  readOnly: false,
  label: '2027-28',
}

function summaryFixture(): DashboardSummary {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'fy', from: '2027-04-01', to: '2028-03-31' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    sales: { total: 1234, phones: 3, today: 500 },
    purchases: { total: 700, phones: 2, today: 0 },
    receivables: { amount: 800, documents: 4, basis: 'current' },
    payables: { amount: 900, documents: 2, basis: 'current' },
  }
}

/** An all-zero business activity response (the empty-period contract:
 *  the backend's authoritative series metadata says zero everywhere, with
 *  the VIEW-APPROPRIATE series identities). */
function emptyBusinessFixture(view: string): DashboardBusinessActivity {
  const series =
    view === 'payments'
      ? [
          { key: 'received', label: 'Received', total: 0, values: [0, 0, 0] },
          { key: 'paid_out', label: 'Paid out', total: 0, values: [0, 0, 0] },
        ]
      : [
          { key: 'sales', label: 'Sales', total: 0, values: [0, 0, 0] },
          { key: 'purchases', label: 'Purchases', total: 0, values: [0, 0, 0] },
        ]
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'month', from: '2027-06-01', to: '2027-06-12' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    view: view as DashboardBusinessActivity['view'],
    granularity: 'daily',
    bucketIds: ['2027-06-01', '2027-06-02', '2027-06-03'],
    points: ['1 Jun 2027', '2 Jun 2027', '3 Jun 2027'],
    series: series as DashboardBusinessActivity['series'],
  }
}

function paymentOverviewFixture(): DashboardPaymentOverview {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'fy', from: '2027-04-01', to: '2028-03-31' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    kind: 'sales',
    basis: 'current',
    totalPayable: 2000,
    paidAmount: 1500,
    outstandingAmount: 500,
    paidPercentage: 75,
    invoiceCounts: { total: 3, paid: 1, partial: 1, unpaid: 1, zeroPayable: 0 },
    state: 'partial',
  }
}

function stockFixture(): DashboardStockOverview {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'fy', from: '2027-04-01', to: '2028-03-31' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    basis: 'current',
    totalUnits: 42,
    regularUnits: 40,
    tradeInUnits: 2,
    costValue: 100000,
    sellingValue: 125000,
    potentialMargin: 25000,
    regularShare: 95.24,
    tradeInShare: 4.76,
  }
}

function recentActivityFixture(): DashboardRecentActivity {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'fy', from: '2027-04-01', to: '2028-03-31' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    records: [],
  }
}

type IOEntry = { isIntersecting: boolean; target: Element }
type IOCallback = (entries: IOEntry[]) => void
const observers: { callback: IOCallback; elements: Element[] }[] = []
let ioVisibility = false

function setIOVisibility(visible: boolean) {
  ioVisibility = visible
  for (const observer of observers) {
    observer.callback(observer.elements.map((target) => ({ isIntersecting: visible, target })))
  }
}

class IntersectionObserverStub {
  private elements: Element[] = []
  constructor(private callback: IOCallback) {
    observers.push({ callback: this.invoke, elements: this.elements })
  }
  private invoke = (entries: IOEntry[]) => this.callback(entries)
  observe = (element: Element) => {
    this.elements.push(element)
    this.callback([{ isIntersecting: ioVisibility, target: element }])
  }
  unobserve = () => {}
  disconnect = () => {}
}

function renderPage(path = '/home') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  fetchMock.mockImplementation((url: string) => {
    if (url.includes('section=summary')) return Promise.resolve(summaryFixture())
    if (url.includes('section=business_activity')) {
      const view = url.includes('view=payments') ? 'payments' : 'business'
      return Promise.resolve(emptyBusinessFixture(view))
    }
    if (url.includes('section=payment_overview')) return Promise.resolve(paymentOverviewFixture())
    if (url.includes('section=stock')) return Promise.resolve(stockFixture())
    if (url.includes('section=recent_activity')) return Promise.resolve(recentActivityFixture())
    return Promise.reject(new Error(`unexpected section: ${url}`))
  })
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
})

afterEach(() => {
  vi.unstubAllGlobals()
  observers.length = 0
  ioVisibility = false
})

describe('DashboardPage — the period contract', () => {
  it('keeps the user-selected period through loading and section refresh (never auto-switches on empty data)', async () => {
    renderPage()
    // The default resolves the financial year…
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    act(() => setIOVisibility(true))
    // …the user narrows to This Month.
    fireEvent.click(screen.getByRole('tab', { name: 'This Month' }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('period=month'))).toBe(true),
    )
    // The all-zero business activity NEVER switches the period back: the
    // This Month tab stays selected.
    expect(screen.getByRole('tab', { name: 'This Month', selected: true })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Financial Year', selected: false })).toBeTruthy()
    // The empty state renders the contextual wording for the month basis.
    expect(screen.getByText('No sales or purchases this month.')).toBeTruthy()
  })

  it('the empty This Month state keeps the chart structure and NEVER offers a duplicate period switch', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('Overview')).toBeTruthy())
    act(() => setIOVisibility(true))
    // Default FY: no switch action (Financial Year is already selected).
    expect(screen.queryByRole('button', { name: 'View Financial Year' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'This Month' }))
    await waitFor(() =>
      expect(screen.getByText('No sales or purchases this month.')).toBeTruthy(),
    )
    // The empty state renders the full chart structure — grid, timeline,
    // legend — and NO duplicate switch action: the global period selector
    // already provides that functionality (the totals footer is removed).
    expect(screen.queryByRole('button', { name: 'View Financial Year' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'This Month', selected: true })).toBeTruthy()
    expect(document.querySelector('svg[viewBox="0 0 640 220"]')).toBeTruthy()
    // The legend stays permanent — 3 occurrences of each series label:
    // the sidebar nav item + the summary card label + the legend item
    // (the totals footer is removed).
    expect(screen.getAllByText('Sales').length).toBe(3)
    expect(screen.getAllByText('Purchases').length).toBe(3)
    // No monetary totals render beneath the graph (§7.2 — the summary
    // cards already state the period's totals).
    expect(screen.queryByText('0.00 Rs.')).toBeNull()
  })

  it('the empty Payments view names the payments basis; the business wording returns when switched back', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('Overview')).toBeTruthy())
    act(() => setIOVisibility(true))
    fireEvent.click(screen.getByRole('tab', { name: 'This Month' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Payments' }))
    await waitFor(() => expect(screen.getByText('No payments recorded this month.')).toBeTruthy())
    // The business tab's wording returns when switched back.
    fireEvent.click(screen.getByRole('tab', { name: 'Sales & Purchases' }))
    await waitFor(() => expect(screen.getByText('No sales or purchases this month.')).toBeTruthy())
  })

  it('shows the resolved date range from the backend period metadata (unobtrusively)', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    // The range line carries the backend-resolved bounds.
    expect(screen.getByText(/1 Apr 2027 – 31 Mar 2028/)).toBeTruthy()
  })
})
