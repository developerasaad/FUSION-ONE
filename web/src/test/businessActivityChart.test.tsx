// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BusinessActivityCard — the ONE permanent chart contract (§ business
 * activity rearchitecture). One chart frame geometry serves every state:
 *
 *   populated / confirmed-empty / pending / error / refreshed — identical
 *   viewBox, padding, gridline count, baseline, timeline allocation and
 *   legend. The dynamic elements are only the bars, the axis VALUES, the
 *   timeline labels and the applicable state indication. The redundant
 *   monetary totals footer beneath the graph is REMOVED (§7.2 — the
 *   summary cards already state the period's totals):
 *
 *   - confirmed empty: the REAL elapsed timeline, the neutral grid, the
 *     zero-labeled baseline, no bars, no invented nonzero axis values, the
 *     contextual caption — and NO duplicate period-switch action (the
 *     global selector owns that);
 *   - pending: the frame with no bars/axis values (never fabricated
 *     zeros), the cached timeline while switching tabs within the SAME
 *     resolved FY + period — never another selection's dates;
 *   - error: the frame + the inline Retry inside the plot region;
 *   - refresh failure: the cached chart stays + the header Retry;
 *   - the shared TrendChart keeps the Analytics message-only empty
 *     presentation when structured mode is off (preserved behavior).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BusinessActivityCard } from '@/features/dashboard/BusinessActivityCard'
import { TrendChart, SERIES } from '@/components/analytics/charts'
import type { DashboardBusinessActivity } from '@/features/dashboard/api'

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

const MONTHLY_POINTS = ['Apr 2027', 'May 2027', 'Jun 2027', 'Jul 2027', 'Aug 2027', 'Sep 2027']

function businessFixture(overrides: Partial<DashboardBusinessActivity> = {}): DashboardBusinessActivity {
  return {
    fy: OPEN_FY_ECHO,
    today: '2027-09-30',
    period: { preset: 'fy', from: '2027-04-01', to: '2027-09-30' },
    readOnly: false,
    snapshotAt: '2027-09-30T04:00:00Z',
    view: 'business',
    granularity: 'monthly',
    bucketIds: MONTHLY_POINTS.map((_, i) => `2027-${String(i + 4).padStart(2, '0')}`),
    points: MONTHLY_POINTS,
    series: [
      { key: 'sales', label: 'Sales', total: 1000, values: [400, 0, 600, 0, 0, 0] },
      { key: 'purchases', label: 'Purchases', total: 500, values: [0, 250, 0, 250, 0, 0] },
    ],
    ...overrides,
  }
}

function paymentsFixture(overrides: Partial<DashboardBusinessActivity> = {}): DashboardBusinessActivity {
  return businessFixture({
    view: 'payments',
    granularity: 'daily',
    bucketIds: ['2027-09-28', '2027-09-29', '2027-09-30'],
    points: ['28 Sep 2027', '29 Sep 2027', '30 Sep 2027'],
    series: [
      { key: 'received', label: 'Received', total: 900, values: [300, 300, 300] },
      { key: 'paid_out', label: 'Paid out', total: 300, values: [100, 100, 100] },
    ],
    ...overrides,
  })
}

function emptyBusinessFixture(): DashboardBusinessActivity {
  return businessFixture({
    series: [
      { key: 'sales', label: 'Sales', total: 0, values: MONTHLY_POINTS.map(() => 0) },
      { key: 'purchases', label: 'Purchases', total: 0, values: MONTHLY_POINTS.map(() => 0) },
    ],
  })
}

function emptyPaymentsFixture(): DashboardBusinessActivity {
  return paymentsFixture({
    series: [
      { key: 'received', label: 'Received', total: 0, values: [0, 0, 0] },
      { key: 'paid_out', label: 'Paid out', total: 0, values: [0, 0, 0] },
    ],
  })
}

function renderCard(fy: string | null = null, period: 'fy' | 'month' = 'fy') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
  })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <BusinessActivityCard fy={fy} period={period} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...utils, queryClient }
}

function chartSvg() {
  return document.querySelector('svg[viewBox="0 0 640 220"]')
}

/** Every <text> element's content inside the chart's SVG. */
function chartTexts(): (string | null)[] {
  return Array.from(chartSvg()!.querySelectorAll('text')).map((t) => t.textContent)
}

beforeEach(() => {
  fetchMock.mockReset()
})

describe('BusinessActivityCard — the permanent chart structure', () => {
  it('populated: bars, currency-axis values, the real timeline and the permanent legend', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('view=payments')) return Promise.resolve(paymentsFixture())
      return Promise.resolve(businessFixture())
    })
    renderCard()
    await waitFor(() => expect(chartTexts()).toContain('1 k'))
    const svg = chartSvg()
    expect(svg).toBeTruthy()
    // 4 gridlines + the zero baseline — the permanent frame.
    expect(svg!.querySelectorAll('line').length).toBe(5)
    // Positive bars render with their tooltip titles.
    const bars = Array.from(svg!.querySelectorAll('rect')).filter((r) => Number(r.getAttribute('height')) > 0)
    expect(bars.length).toBe(4)
    expect(bars[0]!.querySelector('title')!.textContent).toContain('Apr 2027')
    // The currency axis carries the real scale (niceCeil(600) → 1000).
    const texts = chartTexts()
    for (const label of ['250', '500', '750', '1 k']) expect(texts).toContain(label)
    // The authoritative timeline labels render.
    for (const point of MONTHLY_POINTS) expect(texts).toContain(point)
    // The legend row stays the permanent series identity — the redundant
    // monetary totals footer beneath the graph is REMOVED (§7.2: the
    // summary cards already state the period's totals).
    expect(screen.getByText('Sales')).toBeTruthy()
    expect(screen.getByText('Purchases')).toBeTruthy()
    expect(screen.queryByText('500.00 Rs.')).toBeNull()
    // The legend row carries the series swatch identities.
    expect(screen.getByText('Sales & Purchases')).toBeTruthy()
  })

  it('confirmed empty (business view): the same frame, real timeline, zero baseline label, no invented axis values', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(emptyBusinessFixture()))
    renderCard()
    await waitFor(() => expect(screen.getByText('No sales or purchases this financial year.')).toBeTruthy())
    const svg = chartSvg()
    expect(svg).toBeTruthy()
    // IDENTICAL frame geometry: the same 4 gridlines + baseline, the same
    // viewBox — never a separately structured empty chart.
    expect(svg!.querySelectorAll('line').length).toBe(5)
    const texts = chartTexts()
    // The REAL elapsed timeline from the backend's response renders.
    for (const point of MONTHLY_POINTS) expect(texts).toContain(point)
    // The zero baseline's actual value (0) is the ONLY axis figure — no
    // invented nonzero monetary-axis values.
    expect(texts).toContain('0')
    expect(texts).not.toContain('250')
    expect(texts).not.toContain('500')
    expect(texts).not.toContain('750')
    expect(texts).not.toContain('1 k')
    // No positive bars — zero values never render an artificial bar.
    const bars = svg!.querySelectorAll('rect')
    for (const bar of bars) expect(Number(bar.getAttribute('height'))).toBe(0)
    // The permanent legend renders the static series identities; with
    // the totals footer removed there is no monetary repetition beneath
    // the graph.
    expect(screen.getByText('Sales')).toBeTruthy()
    expect(screen.getByText('Purchases')).toBeTruthy()
    expect(screen.queryByText('0.00 Rs.')).toBeNull()
    // NO duplicate period-switch action — the global selector owns that.
    expect(screen.queryByRole('button', { name: 'View Financial Year' })).toBeNull()
  })

  it('confirmed empty (payments view): the payments wording + the payments series identities', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(emptyPaymentsFixture()))
    renderCard()
    fireEvent.click(screen.getByRole('tab', { name: 'Payments' }))
    await waitFor(() => expect(screen.getByText('No payments recorded this financial year.')).toBeTruthy())
    expect(screen.getByText('Received')).toBeTruthy()
    expect(screen.getByText('Paid out')).toBeTruthy()
    expect(screen.queryByText('0.00 Rs.')).toBeNull()
  })

  it('pending: the frame stays mounted with no bars and no axis values — never fabricated figures', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}))
    renderCard()
    // The chart frame is fully mounted from the first frame.
    const svg = chartSvg()
    expect(svg).toBeTruthy()
    expect(svg!.querySelectorAll('line').length).toBe(5)
    // No bars and NO axis labels while unresolved.
    expect(svg!.querySelectorAll('rect').length).toBe(0)
    expect(chartTexts()).toEqual([])
    // The legend rows stay permanent (the static series identities).
    expect(screen.getByText('Sales')).toBeTruthy()
    expect(screen.getByText('Purchases')).toBeTruthy()
    // No monetary values render at all — never fabricated zeros.
    expect(screen.queryByText('0.00 Rs.')).toBeNull()
  })

  it('tab switch within the same FY + period keeps the authoritative timeline mounted', async () => {
    let resolvePayments: ((v: DashboardBusinessActivity) => void) | null = null
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('view=payments')) {
        // The payments response is WITHHELD — the pending state must keep
        // the same period's timeline mounted.
        return new Promise((res) => {
          resolvePayments = res as (v: DashboardBusinessActivity) => void
        })
      }
      return Promise.resolve(businessFixture())
    })
    renderCard()
    await waitFor(() => expect(chartTexts()).toContain('1 k'))
    fireEvent.click(screen.getByRole('tab', { name: 'Payments' }))
    await waitFor(() => expect(screen.getByText('Received')).toBeTruthy())
    // Pending payments view: the SAME period's monthly timeline stays
    // mounted (the timeline identity is FY + period, never the view).
    let texts = chartTexts()
    for (const point of MONTHLY_POINTS) expect(texts).toContain(point)
    // Resolve the payments response: its DAILY timeline replaces the
    // monthly one through the authoritative response only.
    await act(async () => {
      resolvePayments?.(paymentsFixture())
    })
    await waitFor(() => expect(chartTexts()).toContain('28 Sep 2027'))
    texts = chartTexts()
    expect(texts).toContain('28 Sep 2027')
    expect(texts).not.toContain('Apr 2027')
  })

  it("a period change never presents the previous period's dates", async () => {
    fetchMock.mockImplementation((url: string) => {
      const urlStr = String(url)
      if (urlStr.includes('period=month')) {
        return Promise.resolve(
          businessFixture({
            period: { preset: 'month', from: '2027-09-01', to: '2027-09-30' },
            granularity: 'daily',
            bucketIds: ['2027-09-28', '2027-09-29', '2027-09-30'],
            points: ['28 Sep 2027', '29 Sep 2027', '30 Sep 2027'],
          }),
        )
      }
      return Promise.resolve(businessFixture())
    })
    const { rerender } = renderCard(null, 'fy')
    await waitFor(() => {
      for (const point of MONTHLY_POINTS) expect(chartTexts()).toContain(point)
    })
    // Switch to This Month: the unresolved new period renders NO dates —
    // the previous period's timeline is never presented as the new one.
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } } })}>
        <MemoryRouter>
          <BusinessActivityCard fy={null} period="month" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(chartTexts()).not.toContain('Apr 2027'))
  })

  it('a failed request keeps the frame: inline error + Retry inside the plot region', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error('offline')))
    renderCard()
    await waitFor(() => expect(screen.getByText(/Couldn't load the business activity graph/)).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    const svg = chartSvg()
    expect(svg).toBeTruthy()
    expect(svg!.querySelectorAll('line').length).toBe(5)
    // The legend region stays; no fabricated money renders.
    expect(screen.getByText('Sales')).toBeTruthy()
    expect(screen.getByText('Purchases')).toBeTruthy()
    expect(screen.queryByText('0.00 Rs.')).toBeNull()
  })

  it('a failed refresh keeps the cached chart presented with the header Retry', async () => {
    let failRefresh = false
    fetchMock.mockImplementation(() => {
      if (failRefresh) return Promise.reject(new Error('offline'))
      return Promise.resolve(businessFixture())
    })
    const { queryClient } = renderCard()
    await waitFor(() => expect(chartTexts()).toContain('1 k'))
    failRefresh = true
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboard'] })
    })
    await waitFor(() => expect(screen.getByText('Update failed · Retry')).toBeTruthy())
    // The cached bars stay presented.
    expect(chartTexts()).toContain('1 k')
    expect(chartSvg()!.querySelectorAll('rect').length).toBeGreaterThan(0)
    failRefresh = false
    fireEvent.click(screen.getByRole('button', { name: 'Update failed · Retry' }))
    await waitFor(() => expect(screen.queryByText('Update failed · Retry')).toBeNull())
    expect(chartTexts()).toContain('1 k')
  })

  it("rapid view switching ends on the selected view's authoritative data", async () => {
    fetchMock.mockImplementation((url: string) => {
      const urlStr = String(url)
      if (urlStr.includes('view=payments')) return Promise.resolve(paymentsFixture())
      return Promise.resolve(businessFixture())
    })
    renderCard()
    await waitFor(() => expect(chartTexts()).toContain('1 k'))
    // Rapid switching: business → payments → business.
    fireEvent.click(screen.getByRole('tab', { name: 'Payments' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Sales & Purchases' }))
    // The final selection's authoritative data renders; the other view's
    // series identities do not leak into the chart.
    await waitFor(() => expect(chartTexts()).toContain('1 k'))
    expect(screen.getByText('Sales')).toBeTruthy()
    expect(screen.getByText('Purchases')).toBeTruthy()
    expect(screen.queryByText('Received')).toBeNull()
    expect(screen.queryByText('Paid out')).toBeNull()
  })

  it('dense daily timelines thin their labels without dropping buckets', async () => {
    const densePoints = Array.from({ length: 31 }, (_, i) => `${i + 1} Sep 2027`)
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        paymentsFixture({
          granularity: 'daily',
          bucketIds: densePoints.map((_, i) => `2027-09-${String(i + 1).padStart(2, '0')}`),
          points: densePoints,
          series: [
            { key: 'received', label: 'Received', total: 3100, values: densePoints.map(() => 100) },
            { key: 'paid_out', label: 'Paid out', total: 310, values: densePoints.map(() => 10) },
          ],
        }),
      ),
    )
    renderCard()
    fireEvent.click(screen.getByRole('tab', { name: 'Payments' }))
    await waitFor(() => expect(chartSvg()!.querySelectorAll('rect').length).toBe(62))
    const svg = chartSvg()!
    // All 31 buckets carry bars…
    expect(svg.querySelectorAll('rect').length).toBe(62)
    // …but only a thinned set of axis labels renders (≤ 11: the stride
    // keeps the first, every 4th, and the last).
    const timelineTexts = Array.from(svg.querySelectorAll('text')).filter((t) =>
      t.textContent?.includes('Sep 2027'),
    )
    expect(timelineTexts.length).toBeLessThanOrEqual(11)
    expect(timelineTexts.length).toBeGreaterThanOrEqual(8)
  })
})

describe('TrendChart — the shared primitive regression (Analytics policy preserved)', () => {
  it('structured=false keeps the message-only empty presentation (never a chart frame)', () => {
    render(
      <TrendChart
        points={['Apr 2027']}
        series={[{ key: 'sales', label: 'Sales', color: SERIES.sales, values: [0] }]}
        ariaLabel="Monthly sales trend"
        emptyMessage="No sales in this period yet."
      />,
    )
    expect(screen.getByText('No sales in this period yet.')).toBeTruthy()
    expect(chartSvg()).toBeNull()
  })

  it('structured=false renders the populated frame unchanged (single series, no legend)', () => {
    render(
      <TrendChart
        points={['Apr 2027', 'May 2027']}
        series={[{ key: 'sales', label: 'Sales', color: SERIES.sales, values: [10, 0] }]}
        ariaLabel="Monthly sales trend"
      />,
    )
    const svg = chartSvg()
    expect(svg).toBeTruthy()
    expect(svg!.querySelectorAll('line').length).toBe(5)
    // One positive bar.
    expect(svg!.querySelectorAll('rect').length).toBe(2)
    // A single-series chart renders no legend row.
    expect(screen.queryByText('Sales')).toBeNull()
  })
})
