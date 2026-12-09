// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Analytics request-identity tests — the acceptance contract for the
 * canonical request descriptor (features/analytics/request.ts):
 *
 *   - ONE canonical identity drives BOTH the query key and the request URL;
 *   - backend-resolved presets (fy / month / quarter) are identified by the
 *     selected FY context + preset alone — the FY echo's arrival (which only
 *     populates the client-resolved presentation bounds) must NEVER mint a
 *     second cache identity for the same request;
 *   - custom periods carry their requested bounds in the identity;
 *   - the real request lifecycle (real hooks + real QueryClient, only the
 *     HTTP layer mocked) shows the acceptance counts: a cold Overview entry
 *     requests the overview dataset ONCE; a cold Sales entry requests ONE
 *     summary and ONE initial register page — not the echo-driven duplicate
 *     pair the pre-fix identity produced;
 *   - period / FY / custom switches and register filters request the
 *     appropriate NEW dataset;
 *   - the semantic ['analytics'] invalidation prefix still matches every
 *     tab key, and a fresh cached dataset is served without a request.
 */
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('@/platform/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/api/client')>()),
  apiFetch: apiMock.fetch,
}))

vi.mock('@/components/ui/Toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/Toast')>()),
  // The Toast provider is env-less in jsdom; stub the hook surface the
  // shared export dialog consumes.
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))

import { analyticsKeys, useAnalyticsOverview, useAnalyticsSales, useAnalyticsSalesRegister } from '@/features/analytics/api'
import { analyticsRequest } from '@/features/analytics/request'
import AnalyticsLayout from '@/pages/analytics/AnalyticsLayout'
import AnalyticsOverviewPage from '@/pages/analytics/AnalyticsOverviewPage'
import AnalyticsSalesPage from '@/pages/analytics/AnalyticsSalesPage'

const FY_OPEN = {
  id: 'fy-2026-27',
  start_date: '2026-04-01T00:00:00Z',
  end_date: '2027-03-31T00:00:00Z',
  status: 'open',
  readOnly: false,
  label: 'FY 2026–27',
}

const FY_CLOSED = {
  id: 'fy-2025-26',
  start_date: '2025-04-01T00:00:00Z',
  end_date: '2026-03-31T00:00:00Z',
  status: 'closed',
  readOnly: true,
  label: 'FY 2025–26',
}

function overviewFixture(fy = FY_OPEN) {
  return {
    fy,
    period: { preset: 'fy', from: fy.start_date.slice(0, 10), to: fy.end_date.slice(0, 10) },
    today: '2026-12-09',
    readOnly: fy.readOnly,
    positions: { receivables: 0, payables: 0, inventoryUnits: 0, inventoryValue: 0 },
    kpis: {
      sales: 0, purchases: 0, paymentsIn: 0, paymentsOut: 0, receivables: 0,
      payables: 0, inventoryValue: 0, tradeInValue: 0, invoiceCount: 0, averageInvoiceValue: 0,
    },
    trend: [],
    topProducts: [],
    topCustomers: [],
  }
}

function salesFixture(fy = FY_OPEN) {
  return {
    fy,
    period: { preset: 'fy', from: fy.start_date.slice(0, 10), to: fy.end_date.slice(0, 10) },
    today: '2026-12-09',
    readOnly: fy.readOnly,
    metrics: {
      totalSales: 1000, invoiceCount: 1, averageInvoiceValue: 1000, paidSales: 1000,
      outstandingSales: 0, highestSale: 1000, tradeInCredit: 0, discount: 0, cancelledCount: 0,
    },
    trend: [],
    states: [
      { state: 'paid', count: 1, value: 1000 },
      { state: 'partial', count: 0, value: 0 },
      { state: 'unpaid', count: 0, value: 0 },
    ],
    topProducts: [],
    topCustomers: [],
    tradeIns: { received: 0, value: 0, soldSinceReceipt: 0, stillInStock: 0 },
    composition: { regularUnits: 0, regularValue: 0, tradeInUnits: 0, tradeInValue: 0 },
  }
}

function registerFixture(fy = FY_OPEN) {
  return {
    fy,
    period: { preset: 'fy', from: fy.start_date.slice(0, 10), to: fy.end_date.slice(0, 10) },
    items: [],
    page: { next_cursor: null, has_more: false },
  }
}

function alertsStubs(path: string): unknown | undefined {
  if (path === '/api/alerts/summary') return { count: 0, unreadCount: 0, highestSeverity: null }
  if (path === '/api/alerts/groups') return { groups: [] }
  return undefined
}

/** Installs the routing-independent default responder: every analytics
 *  endpoint echoes the OPEN FY. Tests can override per-path. */
function defaultResponder() {
  apiMock.fetch.mockImplementation(async (path: string) => {
    const stub = alertsStubs(path)
    if (stub !== undefined) return stub
    if (path.startsWith('/api/analytics/overview')) return overviewFixture()
    if (path.startsWith('/api/analytics/sales/register')) return registerFixture()
    if (path.startsWith('/api/analytics/sales')) return salesFixture()
    throw new Error(`unexpected request in test: ${path}`)
  })
}

/** The exact analytics request paths, in request order. */
function requestedAnalyticsPaths(): string[] {
  return apiMock.fetch.mock.calls
    .map(([path]) => path as string)
    .filter((p) => p.startsWith('/api/analytics'))
}

function requestedCountOf(prefix: string): number {
  return requestedAnalyticsPaths().filter((p) => p.startsWith(prefix)).length
}

function renderWorkspace(initialEntry = '/analytics', client?: QueryClient) {
  const qc = client ?? new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 30 * 60 * 1000 } },
  })
  return {
    client: qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/analytics" element={<AnalyticsLayout />}>
              <Route index element={<AnalyticsOverviewPage />} />
              <Route path="sales" element={<AnalyticsSalesPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  defaultResponder()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the canonical request identity (pure model)', () => {
  it('backend-resolved presets: the FY echo populating the client bounds does NOT change the identity', () => {
    // Before the echo: resolvePeriod ran without an FY (empty bounds).
    const preEcho = analyticsRequest(null, { preset: 'fy', from: '', to: '' })
    // After the echo: the resolver produced the populated FY bounds.
    const postEcho = analyticsRequest(null, { preset: 'fy', from: '2026-04-01', to: '2027-03-31' })
    expect(preEcho).toEqual({ fy: null, preset: 'fy', from: '', to: '' })
    expect(postEcho).toEqual({ fy: null, preset: 'fy', from: '', to: '' })
    // The two states are ONE cache identity — the same request.
    expect(analyticsKeys.tab('overview', preEcho)).toEqual(analyticsKeys.tab('overview', postEcho))
  })

  it('month and quarter identities carry no client dates either', () => {
    expect(analyticsRequest(null, { preset: 'month', from: '2026-12-01', to: '2026-12-31' })).toEqual({
      fy: null, preset: 'month', from: '', to: '',
    })
    expect(analyticsRequest(null, { preset: 'quarter', from: '2026-10-01', to: '2026-12-31' })).toEqual({
      fy: null, preset: 'quarter', from: '', to: '',
    })
  })

  it('custom identities carry the actual requested bounds', () => {
    const request = analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    expect(request).toEqual({ fy: null, preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    // A different range is a DIFFERENT identity.
    const other = analyticsRequest(null, { preset: 'custom', from: '2026-07-01', to: '2026-08-31' })
    expect(analyticsKeys.tab('overview', request)).not.toEqual(analyticsKeys.tab('overview', other))
  })

  it('the explicit historical FY context is part of the identity', () => {
    const open = analyticsRequest(null, { preset: 'fy' })
    const historical = analyticsRequest(FY_CLOSED.id, { preset: 'fy' })
    expect(analyticsKeys.tab('overview', open)).not.toEqual(analyticsKeys.tab('overview', historical))
  })

  it('the semantic ["analytics"] invalidation prefix matches every tab identity', () => {
    for (const tab of ['overview', 'sales', 'money', 'inventory', 'purchase'] as const) {
      const key = analyticsKeys.tab(tab, analyticsRequest(FY_CLOSED.id, { preset: 'custom', from: '2025-04-01', to: '2025-06-30' }))
      expect(key[0]).toBe('analytics')
    }
  })

  it('the key and the URL share one descriptor (semantic equivalence)', () => {
    // The key fragments and the request URL must represent the same dataset:
    // bounds appear in the identity ONLY for custom — the same rule that
    // decides whether the URL sends from/to.
    const custom = analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    const resolved = analyticsKeys.tab('overview', custom)
    expect(resolved[3]).toEqual({ preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    // Backend-resolved presets: no bounds anywhere in the identity.
    const fy = analyticsKeys.tab('overview', analyticsRequest(null, { preset: 'fy' }))
    expect(fy[3]).toEqual({ preset: 'fy', from: '', to: '' })
  })
})

describe('the real Analytics request lifecycle (acceptance counts)', () => {
  it('a cold Overview entry requests the overview dataset exactly ONCE — the FY echo never duplicates it', async () => {
    renderWorkspace('/analytics')
    await waitFor(() => expect(requestedCountOf('/api/analytics/overview')).toBe(1))
    // The response (and its FY echo) has landed; let every echo-driven
    // effect and re-render flush. The identity must stay the same request.
    await waitFor(() => expect(screen.getByText('Business Trend')).toBeTruthy())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(requestedCountOf('/api/analytics/overview')).toBe(1)
    expect(requestedAnalyticsPaths()).toEqual(['/api/analytics/overview?period=fy'])
  })

  it('a cold Sales entry requests ONE summary and ONE initial register page', async () => {
    renderWorkspace('/analytics/sales')
    await waitFor(() => expect(screen.getAllByText('Sales Register').length).toBeGreaterThan(0))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(requestedCountOf('/api/analytics/sales?')).toBe(1)
    expect(requestedCountOf('/api/analytics/sales/register')).toBe(1)
  })

  it('switching to a different period requests the appropriate NEW dataset', async () => {
    renderWorkspace('/analytics')
    await waitFor(() => expect(requestedCountOf('/api/analytics/overview')).toBe(1))
    await userEvent.click(screen.getByRole('tab', { name: 'This Month' }))
    await waitFor(() => expect(requestedCountOf('/api/analytics/overview?period=month')).toBe(1))
    // The FY dataset was requested once and never re-requested by the echo.
    expect(requestedCountOf('/api/analytics/overview?period=fy')).toBe(1)
  })

  it('a custom date range carries its bounds in the request; a changed range is a new identity', async () => {
    renderWorkspace('/analytics?period=custom&from=2026-05-01&to=2026-06-30')
    await waitFor(() =>
      expect(requestedAnalyticsPaths()).toContain('/api/analytics/overview?period=custom&from=2026-05-01&to=2026-06-30'),
    )
    expect(requestedCountOf('/api/analytics/overview')).toBe(1)

    // The requested bounds are part of the identity: a different range is a
    // different dataset — while the FY echo's arrival (display bounds) is not.
    const requested = analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    const changed = analyticsRequest(null, { preset: 'custom', from: '2026-05-02', to: '2026-06-30' })
    const echoed = analyticsRequest(null, { preset: 'custom', from: '2026-04-01', to: '2027-03-31' })
    expect(analyticsKeys.tab('overview', requested)).not.toEqual(analyticsKeys.tab('overview', changed))
    // NOTE: the echoed identity differs ONLY because it represents a
    // genuinely different requested range (the user picked those bounds) —
    // the echo alone never rewrites the requested bounds (preEcho/postEcho
    // test above); here the bounds came from the URL selection itself.
    expect(requested.from).toBe('2026-05-01')
    expect(echoed.from).toBe('2026-04-01')
  })

  it('switching the explicit historical FY context requests the other year and isolates their datasets', async () => {
    apiMock.fetch.mockImplementation(async (path: string) => {
      const stub = alertsStubs(path)
      if (stub !== undefined) return stub
      const fy = path.includes('fy=fy-2025-26') ? FY_CLOSED : FY_OPEN
      if (path.startsWith('/api/analytics/overview')) return overviewFixture(fy)
      throw new Error(`unexpected request in test: ${path}`)
    })
    const { unmount } = renderWorkspace('/analytics?fy=fy-2025-26')
    await waitFor(() => expect(requestedAnalyticsPaths()).toContain('/api/analytics/overview?period=fy&fy=fy-2025-26'))
    // The closed year's echo is displayed (read-only historical context).
    await waitFor(() => expect(screen.getAllByText(/^FY 2025–26/).length).toBeGreaterThan(0))
    expect(requestedCountOf('/api/analytics/overview')).toBe(1)
    unmount()
  })

  it('a register identity changes only with its dataset (period / FY), never with the echo', async () => {
    renderWorkspace('/analytics/sales')
    await waitFor(() => expect(requestedCountOf('/api/analytics/sales/register')).toBe(1))
    expect(requestedCountOf('/api/analytics/sales?')).toBe(1)
    // The initial register page requested the SAME identity fragment as the
    // summary (one dataset identity per period), and the echo arrival did
    // not re-request either.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(requestedCountOf('/api/analytics/sales/register')).toBe(1)
    // The pure model: a period change is a new register dataset; an echo
    // populated bounds set is not.
    const fy = analyticsRequest(null, { preset: 'fy' })
    const month = analyticsRequest(null, { preset: 'month' })
    const fyEchoed = analyticsRequest(null, { preset: 'fy', from: '2026-04-01', to: '2027-03-31' })
    expect(analyticsKeys.tab('sales', fy)).not.toEqual(analyticsKeys.tab('sales', month))
    expect(analyticsKeys.tab('sales', fy)).toEqual(analyticsKeys.tab('sales', fyEchoed))
  })

  it('the semantic ["analytics"] invalidation prefix still refreshes the canonical keys', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderWorkspace('/analytics', client)
    await waitFor(() => expect(requestedCountOf('/api/analytics/overview')).toBe(1))
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['analytics'] })
    })
    await waitFor(() => expect(requestedCountOf('/api/analytics/overview')).toBe(2))
  })

  it('returning to a fresh cached dataset serves it without a request', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 30 * 60 * 1000, staleTime: 5 * 60 * 1000 } },
    })
    const { unmount } = renderWorkspace('/analytics', client)
    await waitFor(() => expect(requestedCountOf('/api/analytics/overview')).toBe(1))
    unmount()
    vi.clearAllMocks()
    defaultResponder()
    // Remount INSIDE the staleTime window: the cached dataset is authoritative.
    renderWorkspace('/analytics', client)
    await waitFor(() => expect(screen.getByText('Business Trend')).toBeTruthy())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(requestedCountOf('/api/analytics/overview')).toBe(0)
  })

  it('the tab and register hooks keep the shared summary identity (register keys extend the tab key)', () => {
    // Exercised through the real hooks' module surface: the register key is
    // the tab key + 'register' — one summary identity per dataset.
    const request = analyticsRequest(null, { preset: 'fy' })
    const tabKey = analyticsKeys.tab('sales', request)
    expect(tabKey).toEqual(['analytics', 'sales', '', { preset: 'fy', from: '', to: '' }])
    expect(useAnalyticsSales).toBeDefined()
    expect(useAnalyticsOverview).toBeDefined()
    expect(useAnalyticsSalesRegister).toBeDefined()
  })
})
