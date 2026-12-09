// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * DashboardPage — the request-isolation contract (§ independent section
 * loading). Precise request workload accounting per interaction, through
 * the REAL query pipeline (a fresh QueryClient per scenario; only the
 * network layer is mocked, every request URL is recorded):
 *
 *   cold entry → summary only; deferred sections create NO workload;
 *   viewport entry → each visible section exactly once;
 *   Payment Overview tab switch → payment_overview ONLY;
 *   Business Activity tab switch → business_activity ONLY;
 *   a fresh cached re-selection → NO request at all;
 *   global period change → the three period-scoped sections ONLY
 *       (stock + recent_activity are FY-scoped, not period-scoped);
 *   an explicit FY change → the applicable sections for the new FY;
 *   an individual Retry → that section ONLY;
 *   semantic ['analytics'] invalidation → the visible sections refetch;
 *   rapid successive selection changes → the LAST selection's data, never
 *       a superseded selection's figures under the current labels;
 *   leaving + returning → cached sections without redundant refetches;
 *   sign-out (clearQueryCache) → the next entry starts COLD (cache
 *       isolation between sessions).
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
const requestedUrls: string[] = vi.hoisted(() => [] as string[])

vi.mock('@/platform/api/client', () => ({
  apiFetch: (url: string) => {
    requestedUrls.push(url)
    return fetchMock(url)
  },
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

function businessFixture(view: string): DashboardBusinessActivity {
  const payments = view === 'payments'
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'fy', from: '2027-04-01', to: '2028-03-31' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    view: view as DashboardBusinessActivity['view'],
    granularity: 'monthly',
    bucketIds: ['2027-04', '2027-05', '2027-06'],
    points: ['Apr 2027', 'May 2027', 'Jun 2027'],
    series: payments
      ? [
          { key: 'received', label: 'Received', total: 400, values: [200, 100, 100] },
          { key: 'paid_out', label: 'Paid out', total: 150, values: [50, 50, 50] },
        ]
      : [
          { key: 'sales', label: 'Sales', total: 1000, values: [400, 300, 300] },
          { key: 'purchases', label: 'Purchases', total: 500, values: [200, 150, 150] },
        ],
  }
}

function paymentOverviewFixture(kind: string): DashboardPaymentOverview {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'fy', from: '2027-04-01', to: '2028-03-31' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    kind: kind as DashboardPaymentOverview['kind'],
    basis: 'current',
    totalPayable: 2000,
    paidAmount: kind === 'sales' ? 1500 : 700,
    outstandingAmount: kind === 'sales' ? 500 : 1300,
    paidPercentage: kind === 'sales' ? 75 : 35,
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
    records: [
      {
        recordId: 'sale-1',
        kind: 'sale',
        billNumber: 'SAL-2027-28-0001',
        partyName: 'Rahul Sharma',
        amount: 1234,
        date: '2027-06-11',
        status: 'active',
        devices: 1,
      },
    ],
  }
}

function fetchSection(url: string) {
  const urlStr = String(url)
  if (urlStr.includes('section=summary')) return Promise.resolve(summaryFixture())
  if (urlStr.includes('section=business_activity')) {
    return Promise.resolve(businessFixture(urlStr.includes('view=payments') ? 'payments' : 'business'))
  }
  if (urlStr.includes('section=payment_overview')) {
    return Promise.resolve(paymentOverviewFixture(urlStr.includes('kind=purchases') ? 'purchases' : 'sales'))
  }
  if (urlStr.includes('section=stock')) return Promise.resolve(stockFixture())
  if (urlStr.includes('section=recent_activity')) return Promise.resolve(recentActivityFixture())
  return Promise.reject(new Error(`unexpected section: ${url}`))
}

// ── The controllable IntersectionObserver stub ──────────────────────────────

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

/** One requested URL per recorded request, tagged by section. */
function requestedSections(): string[] {
  return requestedUrls.map((url) => url.match(/section=([a-z_]+)/)?.[1] ?? url)
}

function countSection(section: string): number {
  return requestedSections().filter((s) => s === section).length
}

interface RenderOptions {
  path?: string
  staleTime?: number
  queryClient?: QueryClient
}

function renderPage(options: RenderOptions = {}) {
  const queryClient =
    options.queryClient ??
    new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: options.staleTime ?? 0 } } })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[options.path ?? '/home']}>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...utils, queryClient }
}

beforeEach(() => {
  requestedUrls.length = 0
  observers.length = 0
  ioVisibility = false
  fetchMock.mockReset()
  fetchMock.mockImplementation(fetchSection)
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DashboardPage — the request isolation contract', () => {
  it('cold entry requests the summary only; scrolling in requests each section exactly once', async () => {
    renderPage()
    await waitFor(() => expect(countSection('summary')).toBe(1))
    // Deferred: every other section is below the viewport — NO workload.
    expect(requestedSections()).toEqual(['summary'])
    act(() => setIOVisibility(true))
    await waitFor(() => {
      for (const section of [
        'summary',
        'business_activity',
        'payment_overview',
        'stock',
        'recent_activity',
      ]) {
        expect(countSection(section)).toBe(1)
      }
    })
    // No repeat storms while the sections stay visible and idle.
    await new Promise((r) => setTimeout(r, 25))
    expect(requestedSections().length).toBe(5)
  })

  it('switching the Payment Overview selection requests payment_overview ONLY', async () => {
    renderPage({ staleTime: Infinity })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(countSection('payment_overview')).toBe(1))
    const before = requestedUrls.length
    fireEvent.click(screen.getByRole('tab', { name: 'Purchases' }))
    await waitFor(() => expect(requestedUrls.length).toBeGreaterThan(before))
    // Exactly one new request — the payment_overview purchases kind — and
    // NO sibling section moved.
    expect(requestedUrls.slice(before)).toEqual([
      expect.stringContaining('section=payment_overview&period=fy&kind=purchases'),
    ])
    expect(countSection('business_activity')).toBe(1)
    expect(countSection('stock')).toBe(1)
    expect(countSection('recent_activity')).toBe(1)
    expect(countSection('summary')).toBe(1)
  })

  it('switching the Business Activity view requests business_activity ONLY', async () => {
    renderPage({ staleTime: Infinity })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(countSection('business_activity')).toBe(1))
    const before = requestedUrls.length
    fireEvent.click(screen.getByRole('tab', { name: 'Payments' }))
    await waitFor(() => expect(requestedUrls.length).toBeGreaterThan(before))
    expect(requestedUrls.slice(before)).toEqual([
      expect.stringContaining('section=business_activity&period=fy&view=payments'),
    ])
    expect(countSection('payment_overview')).toBe(1)
    expect(countSection('stock')).toBe(1)
    expect(countSection('summary')).toBe(1)
  })

  it('returning to a FRESH cached selection creates NO request at all', async () => {
    // The app's real cache retention (30 minutes): an unobserved query
    // stays cached while its card shows the sibling selection.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    })
    renderPage({ queryClient })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(countSection('payment_overview')).toBe(1))
    fireEvent.click(screen.getByRole('tab', { name: 'Purchases' }))
    await waitFor(() => expect(countSection('payment_overview')).toBe(2))
    // Back to the cached Sales selection — within the freshness window
    // the cache serves it: no new workload.
    const before = requestedUrls.length
    fireEvent.click(screen.getByRole('tab', { name: 'Sales' }))
    await new Promise((r) => setTimeout(r, 25))
    expect(requestedUrls.length).toBe(before)
    expect(screen.getByText('75%')).toBeTruthy()
  })

  it('a global period change requests ONLY the three period-scoped sections', async () => {
    renderPage({ staleTime: Infinity })
    act(() => setIOVisibility(true))
    await waitFor(() => {
      expect(countSection('stock')).toBe(1)
      expect(countSection('recent_activity')).toBe(1)
    })
    const before = requestedUrls.length
    fireEvent.click(screen.getByRole('tab', { name: 'This Month' }))
    await waitFor(() => expect(requestedUrls.length).toBe(before + 3))
    // The month workload: summary, business_activity AND payment_overview
    // for period=month — and the FY-scoped sections stay untouched.
    const newRequests = requestedUrls.slice(before)
    expect(newRequests.some((u) => u.includes('section=summary') && u.includes('period=month'))).toBe(true)
    expect(newRequests.some((u) => u.includes('section=business_activity') && u.includes('period=month'))).toBe(true)
    expect(newRequests.some((u) => u.includes('section=payment_overview') && u.includes('period=month'))).toBe(true)
    expect(countSection('stock')).toBe(1)
    expect(countSection('recent_activity')).toBe(1)
  })

  it('an explicit FY change requests the applicable sections for the NEW FY', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: Infinity } },
    })
    const first = renderPage({ path: '/home?fy=fy-0', queryClient })
    act(() => setIOVisibility(true))
    await waitFor(() => {
      expect(countSection('stock')).toBe(1)
      expect(countSection('recent_activity')).toBe(1)
    })
    // Every request carried the explicit FY.
    expect(requestedUrls.every((u) => !u.includes('fy=') || u.includes('fy=fy-0'))).toBe(true)
    first.unmount()
    // Entering a DIFFERENT explicit FY: the applicable sections request
    // the new context (never the previous year's cache).
    renderPage({ path: '/home?fy=fy-9', queryClient })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(countSection('recent_activity')).toBe(2))
    const newRequests = requestedUrls.filter((u) => u.includes('fy=fy-9'))
    expect(newRequests.length).toBe(5)
  })

  it('an individual Retry re-requests ONLY that section', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('section=stock')) return Promise.reject(new Error('offline'))
      return fetchSection(url)
    })
    renderPage()
    act(() => setIOVisibility(true))
    await waitFor(() => expect(screen.getByText(/Couldn't load the stock overview/)).toBeTruthy())
    const before = requestedUrls.length
    fetchMock.mockImplementation(fetchSection)
    const retryButtons = screen.getAllByRole('button', { name: 'Retry' })
    expect(retryButtons.length).toBe(1)
    fireEvent.click(retryButtons[0])
    await waitFor(() => expect(requestedUrls.length).toBe(before + 1))
    expect(requestedUrls.slice(before)).toEqual([expect.stringContaining('section=stock')])
  })

  it('semantic analytics invalidation refetches the visible dashboard sections', async () => {
    const { queryClient } = renderPage({ staleTime: Infinity })
    act(() => setIOVisibility(true))
    await waitFor(() => {
      expect(countSection('summary')).toBe(1)
      expect(countSection('stock')).toBe(1)
    })
    const before = requestedUrls.length
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['analytics'] })
    })
    await waitFor(() => expect(requestedUrls.length).toBe(before + 5))
  })

  it('rapid Payment Overview selection changes end on the last selection with only its data', async () => {
    renderPage({ staleTime: Infinity })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(screen.getByText('75%')).toBeTruthy())
    // Sales → Purchases → Sales, fast: the final selection is Sales and
    // its authoritative percentage is what renders (75% — the sales
    // figure; never 35% under a Sales label).
    fireEvent.click(screen.getByRole('tab', { name: 'Purchases' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Sales' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Sales', selected: true })).toBeTruthy())
    await waitFor(() => expect(screen.getByText('75%')).toBeTruthy())
    expect(screen.queryByText('35%')).toBeNull()
  })

  it('leaving and returning serves the cached sections without redundant refetches', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    })
    const first = renderPage({ queryClient })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(requestedSections().length).toBe(5))
    first.unmount()
    const before = requestedUrls.length
    // Return (a fresh mount of the same session's client): everything is
    // fresh-cached — NO refetch storm on re-entry.
    const second = renderPage({ queryClient })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(screen.getByText('SAL-2027-28-0001')).toBeTruthy())
    expect(requestedUrls.length).toBe(before)
    second.unmount()
  })

  it('sign-out clears the cache: the next entry requests everything COLD', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    })
    const first = renderPage({ queryClient })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(requestedSections().length).toBe(5))
    first.unmount()
    // The sign-out path clears the whole query cache (session isolation:
    // the next user never receives the previous session's figures).
    queryClient.clear()
    const before = requestedUrls.length
    renderPage({ queryClient })
    act(() => setIOVisibility(true))
    await waitFor(() => expect(requestedUrls.length).toBe(before + 5))
  })
})
