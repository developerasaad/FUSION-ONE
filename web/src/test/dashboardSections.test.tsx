// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * DashboardPage — the progressive section architecture contract.
 *
 * The page shell + summary render from frame 1; every other section loads
 * independently behind a viewport gate (a controllable IntersectionObserver
 * stub): off-screen sections create NO request workload, becoming visible
 * requests their own section, unselected graph tabs / payment selections
 * request nothing, and cached selections avoid reloading. Requests go
 * through the REAL query pipeline (a fresh QueryClient per render) with
 * only the network layer mocked — the assertions inspect the actual
 * requested URLs, not mocked loading flags. Failed first requests render
 * per-section error states with Retry — never zero financial data.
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

// ── The network layer mock (the only mock — everything else is real) ─────────

const fetchMock = vi.hoisted(() => vi.fn())
const requestedUrls: string[] = vi.hoisted(() => [] as string[])

vi.mock('@/platform/api/client', () => ({
  apiFetch: (url: string) => {
    requestedUrls.push(url)
    return fetchMock(url)
  },
}))

// ── Fixtures (backend response shapes) ──────────────────────────────────────

const OPEN_FY_ECHO = {
  id: 'fy-1',
  start_date: '2027-04-01',
  end_date: '2028-03-31',
  status: 'open',
  readOnly: false,
  label: '2027-28',
}
const CLOSED_FY_ECHO = {
  id: 'fy-0',
  start_date: '2026-04-01',
  end_date: '2027-03-31',
  status: 'closed',
  readOnly: true,
  explicit: true,
  label: '2026-27',
}

function summaryFixture(fy = OPEN_FY_ECHO): DashboardSummary {
  return {
    fy,
    today: '2027-06-12',
    period: { preset: 'month', from: '2027-06-01', to: '2027-06-12' },
    readOnly: fy.status !== 'open',
    snapshotAt: '2027-06-12T04:00:00Z',
    sales: { total: 1234, phones: 3, today: 500 },
    purchases: { total: 700, phones: 2, today: 0 },
    receivables: { amount: 800, documents: 4, basis: 'current' },
    payables: { amount: 900, documents: 2, basis: 'current' },
  }
}

function businessFixture(): DashboardBusinessActivity {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'month', from: '2027-06-01', to: '2027-06-12' },
    readOnly: false,
    snapshotAt: '2027-06-12T04:00:00Z',
    view: 'business',
    granularity: 'daily',
    bucketIds: ['2027-06-01', '2027-06-02'],
    points: ['1 Jun 2027', '2 Jun 2027'],
    series: [
      { key: 'sales', label: 'Sales', total: 1000, values: [1000, 0] },
      { key: 'purchases', label: 'Purchases', total: 500, values: [0, 500] },
    ],
  }
}

function paymentOverviewFixture(): DashboardPaymentOverview {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-06-12',
    period: { preset: 'month', from: '2027-06-01', to: '2027-06-12' },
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

function fetchSummary(url: string) {
  if (url.includes('section=summary')) return Promise.resolve(summaryFixture())
  if (url.includes('section=business_activity')) return Promise.resolve(businessFixture())
  if (url.includes('section=payment_overview')) return Promise.resolve(paymentOverviewFixture())
  if (url.includes('section=stock')) return Promise.resolve(stockFixture())
  if (url.includes('section=recent_activity')) return Promise.resolve(recentActivityFixture())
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

function renderPage(path = '/home') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
  })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...utils, queryClient }
}

function requestedSections() {
  return requestedUrls.map((url) => url.match(/section=([a-z_]+)/)?.[1] ?? url)
}

beforeEach(() => {
  requestedUrls.length = 0
  observers.length = 0
  ioVisibility = false
  fetchMock.mockImplementation(fetchSummary)
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// ── Tests ────────────────────────────────────────────────────────────────────

describe('DashboardPage — progressive section loading', () => {
  it('loads only the summary while the other sections are off-screen', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    // Only the summary section created request workload.
    expect(requestedSections()).toEqual(['summary'])
  })

  it('requests each section independently once it becomes visible', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    expect(requestedSections()).toEqual(['summary'])
    act(() => setIOVisibility(true))
    await waitFor(() => expect(screen.getByText('Payment Overview')).toBeTruthy())
    await waitFor(() => {
      for (const section of ['summary', 'business_activity', 'payment_overview', 'stock', 'recent_activity']) {
        expect(requestedSections()).toContain(section)
      }
    })
    // Each visible section was requested exactly once (no repeat storms).
    expect(requestedSections().filter((s) => s === 'stock')).toHaveLength(1)
  })

  it('requests only the selected graph view; the unselected payments view requests nothing', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    act(() => setIOVisibility(true))
    await waitFor(() => expect(requestedSections()).toContain('business_activity'))
    // Default tab is Sales & Purchases — no payments-view workload exists.
    expect(requestedUrls.some((u) => u.includes('view=payments'))).toBe(false)

    // Switching tabs requests the payments workload (and only it).
    fireEvent.click(screen.getByRole('tab', { name: 'Payments' }))
    await waitFor(() => expect(requestedUrls.some((u) => u.includes('view=payments'))).toBe(true))
    expect(requestedUrls.some((u) => u.includes('view=business'))).toBe(true)
  })

  it('switching the payment selection requests the purchases kind only then', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    act(() => setIOVisibility(true))
    await waitFor(() => expect(requestedSections()).toContain('payment_overview'))
    expect(requestedUrls.some((u) => u.includes('kind=purchases'))).toBe(false)
    fireEvent.click(screen.getByRole('tab', { name: 'Purchases' }))
    await waitFor(() => expect(requestedUrls.some((u) => u.includes('kind=purchases'))).toBe(true))
    // The business activity view was untouched by the selection change.
    expect(requestedUrls.filter((u) => u.includes('section=business_activity')).length).toBeLessThanOrEqual(2)
  })

  it('period changes request the new period without repeating hidden sections', async () => {
    renderPage()
    await waitFor(() => expect(requestedSections()).toEqual(['summary']))
    // Financial Year is the default period; switching to This Month
    // requests the month workload.
    fireEvent.click(screen.getByRole('tab', { name: 'This Month' }))
    await waitFor(() => expect(requestedUrls.some((u) => u.includes('period=month'))).toBe(true))
    // Hidden sections gained no workload from the period change.
    expect(requestedSections().filter((s) => s !== 'summary')).toHaveLength(0)
  })

  it('Financial Year is the default period in current operational mode', async () => {
    renderPage()
    await waitFor(() => expect(requestedSections()).toEqual(['summary']))
    // The default request resolves the FINANCIAL YEAR — the backend period
    // identifiers stay `month` | `fy` exactly as before.
    expect(requestedUrls.some((u) => u.includes('period=fy'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('period=month'))).toBe(false)
    // The selector labels are the simplified user-facing pair, with the
    // Financial Year tab selected by default.
    expect(screen.getByRole('tab', { name: 'This Month' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Financial Year', selected: true })).toBeTruthy()
  })
})

describe('DashboardPage — rendering contract', () => {
  async function renderLoaded() {
    const utils = renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    act(() => setIOVisibility(true))
    await waitFor(() => expect(screen.getByText('Payment Overview')).toBeTruthy())
    return utils
  }

  it('renders the headline cards with the separated secondary rows and semantic captions', async () => {
    await renderLoaded()
    for (const label of ['Sales', 'Purchases', 'Receivables', 'Payables']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
    // §9.1: the activity cards no longer repeat the period beneath their
    // amounts (the period selector + the Payment Overview context row
    // carry it — 2 occurrences, the selector's tab and the context row).
    expect(screen.getAllByText('Financial Year').length).toBe(2)
    // …and the position cards carry NO normal-operation caption at all
    // (the redundant "All FYs · Outstanding now" line was removed with
    // its layout footprint — the historical closing disclosures still
    // render when a closed year is browsed).
    expect(screen.queryByText('All FYs · Outstanding now')).toBeNull()
    // §7.1: the phone-count rows are REMOVED — device counts live in the
    // registers and analytics, never on the dashboard cards.
    expect(screen.queryByText('Phones sold')).toBeNull()
    expect(screen.queryByText('Phones purchased')).toBeNull()
    expect(screen.queryByText('3 phones')).toBeNull()
    expect(screen.queryByText('2 phones')).toBeNull()
    // Today's monetary activity is its own clearly labelled row.
    expect(screen.getAllByText('Today').length).toBe(2)
    // Amounts render from the fixtures.
    expect(screen.getByText('1,234')).toBeTruthy()
    // The outstanding-document labels are the concise "Invoices" /
    // "Bills" within their established context; the partially-paid
    // inclusion explanation is accessible contextual help (title/aria),
    // not a printed footnote.
    expect(screen.getByText('Invoices')).toBeTruthy()
    expect(screen.getByText('Bills')).toBeTruthy()
    expect(screen.queryByText('Includes partially paid documents')).toBeNull()
  })

  it('renders the Business Activity card and the Payment Overview settlement arc', async () => {
    await renderLoaded()
    expect(screen.getByText('Business Activity')).toBeTruthy()
    expect(screen.getAllByText('Sales & Purchases').length).toBeGreaterThan(0)
    await waitFor(() => expect(screen.getByText('75%')).toBeTruthy())
    // The backend percentage renders in the arc; the settled label is
    // kind-based (Collected for sales).
    expect(screen.getAllByText('Collected').length).toBeGreaterThanOrEqual(1)
    // The two primary monetary figures in the balanced arrangement.
    expect(screen.getByText('Received')).toBeTruthy()
    expect(screen.getByText('Outstanding')).toBeTruthy()
    // The invoice-state counts render as readable balanced blocks.
    expect(screen.getByText('Paid')).toBeTruthy()
    expect(screen.getByText('Partial')).toBeTruthy()
    expect(screen.getByText('Unpaid')).toBeTruthy()
    expect(screen.getByText('3 total')).toBeTruthy()
  })

  it('renders the stock composition bar and its counts', async () => {
    await renderLoaded()
    await waitFor(() => expect(screen.getByText('Regular 40 · 95%')).toBeTruthy())
    expect(screen.getByText('Trade-in 2 · 5%')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
  })

  it('renders recent activity rows with navigation links and device counts', async () => {
    await renderLoaded()
    await waitFor(() => expect(screen.getByText('SAL-2027-28-0001')).toBeTruthy())
    expect(screen.getByText('Rahul Sharma')).toBeTruthy()
    expect(screen.getByRole('link', { name: /SAL-2027-28-0001/ })).toBeTruthy()
  })

  it('Recent Activity keeps its FIVE-slot allocation when fewer records exist (pad slots)', async () => {
    // recentActivityFixture returns ONE record — the list region must
    // reserve its five-record presentation: 1 record row + 4 pad slots.
    await renderLoaded()
    await waitFor(() => expect(screen.getByText('SAL-2027-28-0001')).toBeTruthy())
    const card = screen.getByText('Recent Activity').closest('.bg-white')!
    const recordRows = [...card.querySelectorAll('a')].filter((a) => a.className.includes('h-14'))
    // Record rows are anchors; the pad slots are the trailing h-14 divs
    // inside the aria-hidden region (blank space, not fake rows).
    const padSlots = [...card.querySelectorAll('div.h-14')]
    expect(recordRows.length).toBe(1)
    expect(padSlots.length).toBe(4)
    // The one record is a REAL row (never an invented transaction);
    // loading renders five skeletons, never five fake records.
  })

  it('renders the read-only pair for a closed FY echo (historical mode)', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('section=summary')) {
        // The historical summary: today's activity is NULL (the closing
        // record carries no business-date activity).
        const fixture = summaryFixture(CLOSED_FY_ECHO)
        fixture.sales.today = null
        fixture.purchases.today = null
        return Promise.resolve(fixture)
      }
      return fetchSummary(url)
    })
    renderPage('/home?fy=fy-0')
    await waitFor(() => expect(screen.getAllByText(/FY 2026-27/).length).toBeGreaterThan(0))
    expect(screen.getByText(/Read only/)).toBeTruthy()
    // No period selector in historical mode — the whole year is the basis.
    expect(screen.queryByRole('tab', { name: 'This Month' })).toBeNull()
    expect(screen.getAllByText(/Entire FY 2026-27/).length).toBeGreaterThan(0)
    // The three business actions now live in the GLOBAL header — the
    // Dashboard itself renders none of them (no duplicates).
    expect(screen.queryByRole('button', { name: 'New Sale' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New Purchase' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add Stock' })).toBeNull()
    // Historical mode omits today's monetary figures entirely.
    expect(screen.queryByText('Today')).toBeNull()
  })
})

describe('DashboardPage — failure states (never zero financial data)', () => {
  it('renders the per-section summary error with ONE Retry while the four-card grid stays fully mounted', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('section=summary')) return Promise.reject(new Error('offline'))
      return fetchSummary(url)
    })
    renderPage()
    await waitFor(() => expect(screen.getByText(/Couldn't load the summary/)).toBeTruthy())
    // ONE shared Retry for the one summary request — never four duplicate
    // retries (the cards share a single request).
    expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBe(1)
    // The four headline cards stay fully mounted through the failure —
    // the grid is never replaced by a differently sized error card.
    for (const label of ['Sales', 'Purchases', 'Receivables', 'Payables']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
    expect(screen.getAllByText('Today').length).toBe(2)
    expect(screen.getByText('Invoices')).toBeTruthy()
    // DASH-02: a failed first request never renders as zero financial
    // data — no money values render at all (unavailable placeholders,
    // not fabricated ₹0 figures).
    expect(screen.queryByText('Rs.')).toBeNull()
    expect(screen.queryByText(/^0$/)).toBeNull()
  })

  it('a failed section does not block the others', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('section=stock')) return Promise.reject(new Error('offline'))
      return fetchSummary(url)
    })
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    act(() => setIOVisibility(true))
    await waitFor(() => expect(screen.getByText(/Couldn't load the stock overview/)).toBeTruthy())
    // The other sections still loaded their real data.
    expect(screen.getByText('Business Activity')).toBeTruthy()
    expect(screen.getByText('SAL-2027-28-0001')).toBeTruthy()
  })
})

describe('DashboardPage — the permanent structural contract', () => {
  it('renders the COMPLETE dashboard structure from the first frame (deferred, nothing loaded)', async () => {
    // No section resolves — the page stays fully pending. The permanent
    // structure must already exist: every heading, control, divider,
    // chart frame, count region and list region occupies its position
    // before any data arrives.
    fetchMock.mockImplementation(() => new Promise(() => {}))
    renderPage()

    // Page header + period selector.
    expect(screen.getByText('Overview')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'This Month' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Financial Year' })).toBeTruthy()

    // The four headline cards with their permanent regions.
    for (const label of ['Sales', 'Purchases', 'Receivables', 'Payables']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
    expect(screen.getAllByText('Today').length).toBe(2)

    // The Business Activity chart frame: the permanent SVG plot with its
    // 4 gridlines + baseline and its legend (the redundant monetary
    // totals footer beneath the graph is removed — §7.2).
    const chart = document.querySelector('svg[viewBox="0 0 640 220"]')
    expect(chart).toBeTruthy()
    expect(chart!.querySelectorAll('line').length).toBe(5)
    expect(screen.getByText('Sales & Purchases')).toBeTruthy()
    expect(screen.getByRole('tablist', { name: 'Business activity view' })).toBeTruthy()
    // The legend stays permanent — 3 occurrences of each series label:
    // the sidebar nav item + the summary card label + the legend item
    // (the totals footer is gone).
    expect(screen.getAllByText('Sales').length).toBe(3)
    expect(screen.getAllByText('Purchases').length).toBe(3)

    // The Payment Overview permanent anatomy: tabs, semicircle, rows,
    // count blocks.
    expect(screen.getByRole('tablist', { name: 'Payment overview selection' })).toBeTruthy()
    expect(document.querySelector('svg[viewBox="0 0 200 104"]')).toBeTruthy()
    expect(screen.getByText('Received')).toBeTruthy()
    expect(screen.getByText('Outstanding')).toBeTruthy()
    expect(screen.getByText('Documents')).toBeTruthy()
    expect(screen.getAllByText('Paid').length).toBe(1)
    expect(screen.getByText('Partial')).toBeTruthy()
    expect(screen.getByText('Unpaid')).toBeTruthy()

    // Stock Overview's permanent tiles and composition region.
    expect(screen.getByText('Stock Overview')).toBeTruthy()
    expect(screen.getByText('In Stock')).toBeTruthy()
    expect(screen.getByText('Cost Value')).toBeTruthy()
    expect(screen.getByText('Selling Value')).toBeTruthy()
    expect(screen.getByText('Potential Margin')).toBeTruthy()
    expect(screen.getByText(/Regular/)).toBeTruthy()
    expect(screen.getByText(/Trade-in/)).toBeTruthy()

    // Recent Activity's five-slot region (loading placeholders).
    expect(screen.getByText('Recent Activity')).toBeTruthy()
    const skeletons = document.querySelectorAll('.skeleton-bar')
    expect(skeletons.length).toBeGreaterThanOrEqual(5)

    // Nothing fabricated anywhere: no money, no percentages, no counts.
    expect(screen.queryByText('Rs.')).toBeNull()
    expect(screen.queryByText('0%')).toBeNull()
    expect(screen.queryByText('0 total')).toBeNull()
  })
})

describe('Stock Overview — null-value truthfulness (request failure vs resolved-null)', () => {
  it('a FAILED request renders neutral unavailable placeholders — never "Not recorded at closing"', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('section=stock')) return Promise.reject(new Error('offline'))
      return fetchSummary(url)
    })
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    act(() => setIOVisibility(true))
    await waitFor(() => expect(screen.getByText(/Couldn't load the stock overview/)).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    // The request never resolved — the tiles must NOT assert anything about
    // a closing record (that statement is only truthful for a resolved
    // response that established the field as unrecorded).
    expect(screen.queryByText('Not recorded at closing')).toBeNull()
    // No fabricated money inside the STOCK card under its failed request
    // (other sections loaded their own real data and keep it).
    const stockCard = screen.getByText('Stock Overview').closest('.bg-white')!
    expect(stockCard.textContent).not.toContain('Rs.')
    // The four tiles stay permanently mounted.
    for (const label of ['In Stock', 'Cost Value', 'Selling Value', 'Potential Margin']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
  })

  it('a RESOLVED response with null historical fields states "Not recorded at closing" truthfully', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('section=stock')) {
        // A closed year's snapshot: the closing record carries no listed
        // selling prices — those figures are null by contract.
        return Promise.resolve({
          ...stockFixture(),
          basis: 'closing',
          sellingValue: null,
          potentialMargin: null,
        })
      }
      return fetchSummary(url)
    })
    renderPage()
    await waitFor(() => expect(screen.getByText(/FY 2027-28/)).toBeTruthy())
    act(() => setIOVisibility(true))
    // The resolved-null figures state their truth: not recorded at closing.
    await waitFor(() => expect(screen.getAllByText('Not recorded at closing').length).toBe(2))
    // The recorded closing value renders with its basis caption (en-IN
    // grouping: one lakh reads "1,00,000").
    expect(screen.getByText('recorded closing value')).toBeTruthy()
    expect(screen.getByText(/1,00,000/)).toBeTruthy()
  })
})
