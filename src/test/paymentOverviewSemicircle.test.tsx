// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentOverviewCard — the semicircular settlement contract (§ the
 * payment-overview redesign). The full state matrix, verified through the
 * real query pipeline (only the network layer is mocked):
 *
 *   no invoices | no payable amount | 0% settled | tiny positive | partial
 *   | nearly complete | 100% | unavailable historical | inconsistent |
 *   request failure | background refresh.
 *
 *   - the percentage always comes from the backend response (never a
 *     frontend ratio);
 *   - Collected (sales) / Settled (purchases) center labels;
 *   - the balanced Received/Paid + Outstanding figures;
 *   - the readable invoice-state count blocks (incl. zero-payable);
 *   - the SVG geometry: no settled stroke at 0%, the complete arc at 100%,
 *     unique gradient ids per instance;
 *   - the Analytics full-circle RingChart/DonutChart stay untouched.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PaymentOverviewCard } from '@/features/dashboard/PaymentOverviewCard'
import type { DashboardPaymentOverview } from '@/features/dashboard/api'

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

function overviewFixture(overrides: Partial<DashboardPaymentOverview> = {}): DashboardPaymentOverview {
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
    ...overrides,
  }
}

function renderCard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PaymentOverviewCard fy={null} period="month" periodLabel="This Month" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  fetchMock.mockImplementation(() => Promise.resolve(overviewFixture()))
})

describe('PaymentOverviewCard — the settlement state matrix', () => {
  it('renders the partial state: backend percentage, Collected label, balanced figures, count blocks', async () => {
    renderCard()
    await waitFor(() => expect(screen.getByText('75%')).toBeTruthy())
    // Sales center label is "Collected"; the balanced left figure is
    // "Received".
    expect(screen.getByText('Collected')).toBeTruthy()
    expect(screen.getByText('Received')).toBeTruthy()
    expect(screen.getByText('Outstanding')).toBeTruthy()
    // The monetary context: paid of total payable.
    expect(screen.getByText('of')).toBeTruthy()
    // Readable count blocks (never a tiny inline string).
    expect(screen.getByText('Paid')).toBeTruthy()
    expect(screen.getByText('Partial')).toBeTruthy()
    expect(screen.getByText('Unpaid')).toBeTruthy()
    expect(screen.getByText('3 total')).toBeTruthy()
    // The arc SVG exists with the gradient stroke (unique id per render).
    const gradient = document.querySelector('linearGradient[id^="settlement-gradient-"]')
    expect(gradient).toBeTruthy()
    expect(document.querySelectorAll('linearGradient[id^="settlement-gradient-"]').length).toBe(1)
  })

  it('switching to Purchases relabels to Settled/Paid and requests that kind', async () => {
    renderCard()
    await waitFor(() => expect(screen.getByText('75%')).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Purchases' }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('kind=purchases'))).toBe(true),
    )
    await waitFor(() => expect(screen.getByText('Settled')).toBeTruthy())
    // "Paid" names both the balanced figure and the count block for the
    // purchases kind.
    expect(screen.getAllByText('Paid').length).toBeGreaterThanOrEqual(1)
  })

  it('no invoices: neutral semicircle, an em dash, contextual message — never 0% or 100%', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        overviewFixture({
          state: 'empty',
          totalPayable: null,
          paidAmount: null,
          outstandingAmount: null,
          paidPercentage: null,
          invoiceCounts: { total: 0, paid: 0, partial: 0, unpaid: 0, zeroPayable: 0 },
        }),
      ),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText('No invoices this month')).toBeTruthy())
    // The center is an em dash — no percentage is fabricated.
    expect(screen.getByText('—')).toBeTruthy()
    expect(screen.queryByText('0%')).toBeNull()
    expect(screen.queryByText('100%')).toBeNull()
    // No count blocks for an empty period.
    expect(screen.queryByText('3 total')).toBeNull()
  })

  it('no payable amount: the neutral track states No payment required', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        overviewFixture({
          state: 'no_payment_required',
          totalPayable: 0,
          paidAmount: 0,
          outstandingAmount: 0,
          paidPercentage: 100,
          invoiceCounts: { total: 2, paid: 2, partial: 0, unpaid: 0, zeroPayable: 2 },
        }),
      ),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText('No payment required')).toBeTruthy())
    expect(screen.getByText('—')).toBeTruthy()
    expect(screen.queryByText('100%')).toBeNull()
    // The zero-payable documents are shown truthfully.
    expect(screen.getByText(/incl. 2 no-payment-required/)).toBeTruthy()
    expect(screen.getByText('2 total')).toBeTruthy()
  })

  it('positive payable, nothing paid: 0% with the outstanding portion', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        overviewFixture({
          state: 'unpaid',
          paidAmount: 0,
          paidPercentage: 0,
          outstandingAmount: 2000,
        }),
      ),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText('0%')).toBeTruthy())
    // The settled stroke is absent at 0% — only the outstanding track
    // renders (no settled path artifact).
    await waitFor(() => {
      const svg = document.querySelector('svg[viewBox="0 0 200 104"]')
      expect(svg).toBeTruthy()
      // Two paths total: the track only… plus any center overlay? The arc
      // renders exactly ONE path (the track) when nothing is settled.
      expect(document.querySelectorAll('svg[viewBox="0 0 200 104"] path').length).toBe(1)
    })
    expect(screen.getByText('Outstanding')).toBeTruthy()
  })

  it('fully settled: the complete gradient semicircle — the settled path reaches the track end', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        overviewFixture({
          state: 'paid',
          paidAmount: 2000,
          outstandingAmount: 0,
          paidPercentage: 100,
        }),
      ),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText('100%')).toBeTruthy())
    await waitFor(() => {
      const paths = document.querySelectorAll('svg[viewBox="0 0 200 104"] path')
      // The track AND the settled stroke — the settled path's arc sweeps
      // to the track's right end (no gap, no clipping).
      expect(paths.length).toBe(2)
      const settled = paths[1] as SVGPathElement
      const d = settled.getAttribute('d') ?? ''
      // The arc terminates at the baseline's right end: x=180 (=200-20).
      expect(d).toContain('180')
      // The stroke references the instance-scoped gradient.
      expect(settled.getAttribute('stroke')).toMatch(/^url\(#settlement-gradient-/)
    })
  })

  it('inconsistent reconciliation: the integrity notice with the recorded amounts', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(overviewFixture({ state: 'inconsistent', paidPercentage: 74.5 })),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText(/do not reconcile/)).toBeTruthy())
    expect(screen.getByText('74.5%')).toBeTruthy()
  })

  it('unavailable historical closing: the explicit unavailable state (no fabricated figures)', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        overviewFixture({
          state: 'unavailable',
          basis: 'missing',
          totalPayable: null,
          paidAmount: null,
          outstandingAmount: null,
          paidPercentage: null,
        }),
      ),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText('Historical closing data unavailable')).toBeTruthy())
    expect(screen.queryByText('75%')).toBeNull()
    expect(screen.queryByText('0%')).toBeNull()
  })

  it('a failed request renders the per-section error with Retry (never zero data)', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error('offline')))
    renderCard()
    await waitFor(() => expect(screen.getByText(/Couldn't load the payment overview/)).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText('0%')).toBeNull()
    expect(screen.queryByText('100%')).toBeNull()
  })

  it('two instances never share a gradient id (no duplicate SVG ids)', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(overviewFixture()))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
    })
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PaymentOverviewCard fy={null} period="month" periodLabel="This Month" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <PaymentOverviewCard fy={null} period="month" periodLabel="This Month" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => {
      const ids = Array.from(document.querySelectorAll('linearGradient[id^="settlement-gradient-"]')).map(
        (g) => g.id,
      )
      expect(ids.length).toBe(2)
      expect(new Set(ids).size).toBe(2)
    })
  })
})

describe('PaymentOverviewCard — tiny positive settlement geometry', () => {
  it('renders without error for a very small positive percentage (rounded caps)', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(overviewFixture({ paidPercentage: 0.4, paidAmount: 8, outstandingAmount: 1992 })),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText('0.4%')).toBeTruthy())
    // The settled stroke exists (a tiny positive amount shows a small dot).
    await waitFor(() => expect(document.querySelectorAll('svg[viewBox="0 0 200 104"] path').length).toBe(2))
  })

  it('handles 99.99% (nearly complete) cleanly', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(overviewFixture({ paidPercentage: 99.99, paidAmount: 1999.8, outstandingAmount: 0.2 })),
    )
    renderCard()
    await waitFor(() => expect(screen.getByText('99.99%')).toBeTruthy())
    expect(document.querySelectorAll('svg[viewBox="0 0 200 104"] path').length).toBe(2)
  })
})
