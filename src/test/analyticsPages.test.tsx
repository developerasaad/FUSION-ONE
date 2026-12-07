// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Analytics frontend — navigation (the five tabs), filters, KPI rendering,
 * tables, loading/empty/error states, notice rendering/navigation, the
 * Purchase tab and the shared export dialog flows.
 *
 * Follows the established test conventions: feature-module mocks
 * (vi.mock of the data layer — the Go analytics endpoint hooks), a fresh
 * QueryClient per render, and MemoryRouter for routing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// ── Feature-module mocks (the data layer is covered by unit suites) ─────────

const PERIOD = { preset: 'fy' as const, from: '2026-04-01', to: '2027-03-31' }
/** The backend's resolved-FY echo every analytics response carries (the
 *  layout's FY label + the export dialog's bounds derive from it). */
const FY_ECHO = {
  id: 'fy1',
  start_date: '2026-04-01',
  end_date: '2027-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2026–27',
}

const ENVELOPE = { period: PERIOD, today: '2026-10-31', readOnly: false, fy: FY_ECHO }

const overviewFixture = {
  ...ENVELOPE,
  positions: { receivables: 14500, payables: 75000, inventoryUnits: 2, inventoryValue: 23000 },
  kpis: {
    sales: 54500,
    purchases: 215000,
    paymentsIn: 40000,
    paymentsOut: 100000,
    receivables: 14500,
    payables: 75000,
    inventoryValue: 23000,
    tradeInValue: 3000,
    invoiceCount: 2,
    averageInvoiceValue: 27250,
  },
  trend: [
    { month: '2026-10', sales: 35000, purchases: 100000, paymentsIn: 35000, paymentsOut: 100000 },
    { month: '2026-11', sales: 19500, purchases: 115000, paymentsIn: 5000, paymentsOut: 0 },
  ],
  topProducts: [
    { key: 'Samsung Galaxy S22', brand: 'Samsung', model: 'Galaxy S22', units: 1, revenue: 35000 },
    { key: 'Apple iPhone 13', brand: 'Apple', model: 'iPhone 13', units: 1, revenue: 19500 },
  ],
  topCustomers: [
    { partyId: 'pa', name: 'Aditya Singh', invoiceCount: 1, revenue: 35000, due: 0 },
    { partyId: 'pb', name: 'Priya Verma', invoiceCount: 1, revenue: 19500, due: 14500 },
  ],
}

const salesFixture = {
  ...ENVELOPE,
  metrics: {
    totalSales: 54500,
    invoiceCount: 2,
    averageInvoiceValue: 27250,
    paidSales: 40000,
    outstandingSales: 14500,
    highestSale: 35000,
    tradeInCredit: 3000,
    discount: 500,
    cancelledCount: 1,
  },
  trend: overviewFixture.trend,
  states: [
    { state: 'paid' as const, count: 1, value: 35000 },
    { state: 'partial' as const, count: 1, value: 19500 },
    { state: 'unpaid' as const, count: 0, value: 0 },
  ],
  topProducts: overviewFixture.topProducts,
  topCustomers: overviewFixture.topCustomers,
  tradeIns: { received: 1, value: 3000, soldSinceReceipt: 0, stillInStock: 1 },
  composition: { regularUnits: 1, regularValue: 20000, tradeInUnits: 1, tradeInValue: 3000 },

}

const salesRegisterFixture = {
  fy: ENVELOPE.fy,
  period: ENVELOPE.period,
  items: [
    { id: 's1', date: '2026-10-07', billNumber: 'SAL-2026-27-0001', itemName: 'Samsung Galaxy S22', customer: 'Aditya Singh', items: 1, total: 35000, paid: 35000, due: 0, state: 'paid' as const },
    { id: 's2', date: '2026-11-02', billNumber: 'SAL-2026-27-0002', itemName: 'Apple iPhone 13', customer: 'Priya Verma', items: 1, total: 19500, paid: 5000, due: 14500, state: 'partial' as const },
  ],
  page: { next_cursor: null, has_more: false },
}

const moneyFixture = {
  ...ENVELOPE,
  positions: overviewFixture.positions,
  ageReference: '2026-11-04',
  flows: { moneyIn: 40000, moneyOut: 100000, netMovement: -60000, paymentsInCount: 2, paymentsOutCount: 1 },
  trend: overviewFixture.trend,
  methods: [
    { label: 'UPI', moneyIn: 35000, moneyOut: 100000 },
    { label: 'Cash', moneyIn: 5000, moneyOut: 0 },
  ],
  ageing: [
    { label: '0–30 days', count: 1, amount: 14500 },
    { label: '31–60 days', count: 0, amount: 0 },
    { label: '61–90 days', count: 0, amount: 0 },
    { label: '90+ days', count: 0, amount: 0 },
  ],
  outstandingRows: [
    { partyId: 'pb', name: 'Priya Verma', due: 14500, invoiceCount: 1, oldest: '2026-11-02', ageDays: 2 },
  ],
  outstandingPurchases: [
    { key: 'p2', billNumber: 'PUR-2026-27-0002', party: 'Shree Balaji Mobiles', due: 51000, date: '2026-11-05', ageDays: 0 },
    { key: 'p4', billNumber: 'PUR-2026-27-0004', party: 'Gupta Electronics', due: 24000, date: '2026-12-01', ageDays: 0 },
  ],
  receivables: 14500,
  payables: 75000,

}

const moneyRegisterFixture = {
  fy: ENVELOPE.fy,
  period: ENVELOPE.period,
  items: [
    { id: 'in-pi1', date: '2026-10-07', direction: 'in' as const, party: 'Aditya Singh', document: 'SAL-2026-27-0001', method: 'UPI', account: 'HDFC Current Account', amount: 35000 },
    { id: 'in-pi2', date: '2026-11-03', direction: 'in' as const, party: 'Priya Verma', document: 'SAL-2026-27-0002', method: 'Cash', account: 'Cash', amount: 5000 },
    { id: 'out-po1', date: '2026-10-05', direction: 'out' as const, party: 'Shree Balaji Mobiles', document: 'PUR-2026-27-0001', method: 'UPI', account: 'HDFC Current Account', amount: 100000 },
  ],
  page: { next_cursor: null, has_more: false },
}

const inventoryFixture = {
  ...ENVELOPE,
  valuation: { units: 2, costValue: 23000, sellingValue: 28000, potentialMargin: 5000 },
  composition: { regularUnits: 1, regularValue: 20000, tradeInUnits: 1, tradeInValue: 3000 },
  ageing: {
    buckets: [
      { label: '0–30 days', count: 1, amount: 3000 },
      { label: '31–60 days', count: 0, amount: 0 },
      { label: '61–90 days', count: 0, amount: 0 },
      { label: '90+ days', count: 1, amount: 20000 },
    ],
    averageAgeDays: 46,
    oldestAgeDays: 60,
    aged90Plus: { count: 1, value: 20000 },
    tradeInAged60Plus: { count: 0, value: 0 },
  },
  brands: [
    { brand: 'Samsung', count: 1, costValue: 20000, sellingValue: 25000 },
    { brand: 'Vivo', count: 1, costValue: 3000, sellingValue: 3000 },
  ],
  acquiredInPeriod: 2,
  acquiredCost: 23000,

}

const inventoryRegisterFixture = {
  fy: ENVELOPE.fy,
  period: ENVELOPE.period,
  items: [
    { id: 'i3', brand: 'Samsung', model: 'Galaxy S23', imei: 'B1', source: 'purchase' as const, acquired: '2026-09-01', ageDays: 60, cost: 20000, selling: 25000 },
    { id: 'i4', brand: 'Vivo', model: 'V25', imei: 'B2', source: 'trade_in' as const, acquired: '2026-10-07', ageDays: 24, cost: 3000, selling: 3000 },
  ],
  page: { next_cursor: null, has_more: false },
}

const purchaseFixture = {
  ...ENVELOPE,
  metrics: {
    totalPurchases: 215000,
    billCount: 3,
    averageBillValue: 71666.67,
    paidPurchases: 140000,
    outstandingPurchases: 75000,
    virtualBillCount: 2,
  },
  trend: [
    { label: 'Oct 2026', value: 100000 },
    { label: 'Nov 2026', value: 91000 },
    { label: 'Dec 2026', value: 24000 },
  ],

}

const purchaseRegisterFixture = {
  fy: ENVELOPE.fy,
  period: ENVELOPE.period,
  items: [
    { id: 'p1', date: '2026-10-05', billNumber: 'PUR-2026-27-0001', supplier: 'Shree Balaji Mobiles', itemName: 'Samsung Galaxy S22, Apple iPhone 13', total: 100000, paid: 100000, balance: 0, state: 'paid' as const },
    { id: 'p2', date: '2026-11-05', billNumber: 'PUR-2026-27-0002', supplier: 'Shree Balaji Mobiles', itemName: 'Google Pixel 8', total: 91000, paid: 40000, balance: 51000, state: 'partial' as const },
    { id: 'p4', date: '2026-12-01', billNumber: 'PUR-2026-27-0004', supplier: 'Gupta Electronics', itemName: 'Poco X6 5G, Samsung Galaxy M14', total: 24000, paid: 0, balance: 24000, state: 'unpaid' as const },
  ],
  page: { next_cursor: null, has_more: false },
  facets: { suppliers: ['Gupta Electronics', 'Shree Balaji Mobiles'] },
  totals: { count: 3, total: 215000, paid: 140000, balance: 75000 },
}

/** The zero-response variants every endpoint returns for an empty period. */
const emptyOverview = {
  ...ENVELOPE,
  positions: { receivables: 0, payables: 0, inventoryUnits: 0, inventoryValue: 0 },
  kpis: { sales: 0, purchases: 0, paymentsIn: 0, paymentsOut: 0, receivables: 0, payables: 0, inventoryValue: 0, tradeInValue: 0, invoiceCount: 0, averageInvoiceValue: 0 },
  trend: [],
  topProducts: [],
  topCustomers: [],
}
const emptySales = {
  ...ENVELOPE,
  metrics: { totalSales: 0, invoiceCount: 0, averageInvoiceValue: 0, paidSales: 0, outstandingSales: 0, highestSale: 0, tradeInCredit: 0, discount: 0, cancelledCount: 0 },
  trend: [],
  states: [
    { state: 'paid' as const, count: 0, value: 0 },
    { state: 'partial' as const, count: 0, value: 0 },
    { state: 'unpaid' as const, count: 0, value: 0 },
  ],
  topProducts: [],
  topCustomers: [],
  tradeIns: { received: 0, value: 0, soldSinceReceipt: 0, stillInStock: 0 },
  composition: { regularUnits: 0, regularValue: 0, tradeInUnits: 0, tradeInValue: 0 },
}
const emptyMoney = {
  ...ENVELOPE,
  positions: emptyOverview.positions,
  ageReference: '2026-10-31',
  flows: { moneyIn: 0, moneyOut: 0, netMovement: 0, paymentsInCount: 0, paymentsOutCount: 0 },
  trend: [],
  methods: [],
  ageing: [],
  outstandingRows: [],
  outstandingPurchases: [],
  receivables: 0,
  payables: 0,
}
const emptyInventory = {
  ...ENVELOPE,
  valuation: { units: 0, costValue: 0, sellingValue: 0, potentialMargin: 0 },
  composition: { regularUnits: 0, regularValue: 0, tradeInUnits: 0, tradeInValue: 0 },
  ageing: {
    buckets: [],
    averageAgeDays: 0,
    oldestAgeDays: 0,
    aged90Plus: { count: 0, value: 0 },
    tradeInAged60Plus: { count: 0, value: 0 },
  },
  brands: [],
  acquiredInPeriod: 0,
  acquiredCost: 0,
}
const emptyPurchase = {
  ...ENVELOPE,
  metrics: { totalPurchases: 0, billCount: 0, averageBillValue: 0, paidPurchases: 0, outstandingPurchases: 0, virtualBillCount: 0 },
  trend: [],
}

const emptyRegisterPage = (items: unknown[] = []) => ({
  fy: ENVELOPE.fy,
  period: ENVELOPE.period,
  items,
  page: { next_cursor: null, has_more: false },
})

/** One tab's hook state (data / loading / error / refetch). */
interface TabState {
  data: unknown
  isLoading: boolean
  isError: boolean
  error: unknown
  refetch: ReturnType<typeof vi.fn>
}

function tabState(data: unknown): TabState {
  return { data, isLoading: false, isError: false, error: null, refetch: vi.fn() }
}

const analyticsState = vi.hoisted(() => {
  // Placeholder states — the real fixtures are assigned in beforeEach
  // (vi.hoisted runs before the module body initializes them).
  const empty = () => ({ data: undefined, isLoading: false, isError: false, error: null, refetch: vi.fn() })
  const regEmpty = () => ({
    data: undefined,
    isLoading: false,
    isFetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  })
  return {
    mode: 'full' as 'full' | 'empty',
    overview: empty(),
    sales: empty(),
    money: empty(),
    inventory: empty(),
    purchase: empty(),
    salesRegister: regEmpty(),
    moneyRegister: regEmpty(),
    inventoryRegister: regEmpty(),
    purchaseRegister: regEmpty(),
  }
})

interface RegisterState {
  data?: { pages: unknown[] }
  isLoading: boolean
  isFetching: boolean
  isFetchingNextPage: boolean
  hasNextPage: boolean
  fetchNextPage: ReturnType<typeof vi.fn>
  refetch: ReturnType<typeof vi.fn>
}

const analytics = analyticsState as unknown as {
  mode: 'full' | 'empty'
  overview: TabState
  sales: TabState
  money: TabState
  inventory: TabState
  purchase: TabState
  salesRegister: RegisterState
  moneyRegister: RegisterState
  inventoryRegister: RegisterState
  purchaseRegister: RegisterState
  purchaseControls: { search: string; supplier: string; status: string; sort: string }
}

function resultOf(state: TabState, emptyVariant: unknown) {
  return {
    data: analytics.mode === 'empty' ? emptyVariant : state.data,
    isLoading: state.isLoading,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
  }
}

function registerResultOf(state: RegisterState, fullPage: unknown, emptyItems: unknown[] = []) {
  const page = analytics.mode === 'empty'
    ? emptyRegisterPage(emptyItems)
    : fullPage
  return {
    data: state.data === undefined ? undefined : { pages: [page] },
    isLoading: state.data === undefined ? true : false,
    isFetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: state.fetchNextPage,
    refetch: state.refetch,
  }
}

vi.mock('@/features/analytics/api', () => ({
  useAnalyticsOverview: () => resultOf(analyticsState.overview, emptyOverview),
  useAnalyticsSales: () => resultOf(analyticsState.sales, emptySales),
  useAnalyticsMoney: () => resultOf(analyticsState.money, emptyMoney),
  useAnalyticsInventory: () => resultOf(analyticsState.inventory, emptyInventory),
  useAnalyticsPurchase: () => resultOf(analyticsState.purchase, emptyPurchase),
  useAnalyticsSalesRegister: () => registerResultOf(analyticsState.salesRegister, salesRegisterFixture),
  useAnalyticsMoneyRegister: () => registerResultOf(analyticsState.moneyRegister, moneyRegisterFixture),
  useAnalyticsInventoryRegister: () => registerResultOf(analyticsState.inventoryRegister, inventoryRegisterFixture),
  useAnalyticsPurchaseRegister: (_fy: unknown, _period: unknown, controls: { search: string; supplier: string; status: string; sort: string }) => {
    // The interactive working set is server-evaluated: the mock filters
    // its fixture by the CURRENT controls (the same haystack rule).
    const all = purchaseRegisterFixture.items as Array<{
      supplier: string
      state: string
      billNumber: string
      itemName: string
      total: number
      paid: number
      balance: number
    }>
    const q = controls.search.trim().toLowerCase()
    const filtered = all.filter((r) => {
      if (controls.supplier && r.supplier !== controls.supplier) return false
      if (controls.status && r.state !== controls.status) return false
      if (q) {
        const haystack = `${r.billNumber} ${r.supplier} ${r.itemName}`.toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
    // Empty-mode: the zero-response variant every register returns for an
    // empty period (no rows).
    const items = analyticsState.mode === 'empty' ? [] : filtered
    const totals = items.reduce(
      (acc, r) => ({
        count: acc.count + 1,
        total: acc.total + r.total,
        paid: acc.paid + r.paid,
        balance: acc.balance + r.balance,
      }),
      { count: 0, total: 0, paid: 0, balance: 0 },
    )
    const page = { ...purchaseRegisterFixture, items, totals }
    const state = analyticsState.purchaseRegister
    return {
      data: state.data === undefined ? undefined : { pages: [page] },
      isLoading: state.data === undefined ? true : false,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      fetchNextPage: state.fetchNextPage,
      refetch: state.refetch,
    }
  },
}))


vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))

const alertsGroupsState = vi.hoisted(() => ({
  groups: [] as Array<Record<string, unknown>>,
  isLoading: false,
  isError: false,
  isRefreshing: false,
  refetch: vi.fn(),
}))

vi.mock('@/features/alerts/useAlerts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/alerts/useAlerts')>()),
  useAlertsGroups: (enabled = true) => (enabled ? alertsGroupsState : { ...alertsGroupsState, isLoading: false }),
}))

const exportMocks = vi.hoisted(() => ({
  exportReport: vi.fn().mockResolvedValue('Sales_Register_FY2026-2027.xlsx'),
}))

vi.mock('@/features/reports/export', () => exportMocks)

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({
    toast: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    remove: vi.fn(),
  }),
}))

// ── Pages under test ──────────────────────────────────────────────────────────

import AnalyticsLayout from '@/pages/analytics/AnalyticsLayout'
import AnalyticsOverviewPage from '@/pages/analytics/AnalyticsOverviewPage'
import AnalyticsSalesPage from '@/pages/analytics/AnalyticsSalesPage'
import AnalyticsMoneyPage from '@/pages/analytics/AnalyticsMoneyPage'
import AnalyticsInventoryPage from '@/pages/analytics/AnalyticsInventoryPage'
import AnalyticsPurchasePage from '@/pages/analytics/AnalyticsPurchasePage'
function renderAt(path: string): ReturnType<typeof render> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="analytics" element={<AnalyticsLayout />}>
            <Route index element={<AnalyticsOverviewPage />} />
            <Route path="sales" element={<AnalyticsSalesPage />} />
            <Route path="money" element={<AnalyticsMoneyPage />} />
            <Route path="inventory" element={<AnalyticsInventoryPage />} />
            <Route path="purchase" element={<AnalyticsPurchasePage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  analytics.mode = 'full'
  analytics.overview = tabState(overviewFixture)
  analytics.sales = tabState(salesFixture)
  analytics.money = tabState(moneyFixture)
  analytics.inventory = tabState(inventoryFixture)
  analytics.purchase = tabState(purchaseFixture)
  analytics.salesRegister = { data: { pages: [salesRegisterFixture] }, isLoading: false, isFetching: false, isFetchingNextPage: false, hasNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn() }
  analytics.moneyRegister = { data: { pages: [moneyRegisterFixture] }, isLoading: false, isFetching: false, isFetchingNextPage: false, hasNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn() }
  analytics.inventoryRegister = { data: { pages: [inventoryRegisterFixture] }, isLoading: false, isFetching: false, isFetchingNextPage: false, hasNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn() }
  analytics.purchaseRegister = { data: { pages: [purchaseRegisterFixture] }, isLoading: false, isFetching: false, isFetchingNextPage: false, hasNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn() }
  exportMocks.exportReport.mockClear()
})

// ── Navigation ────────────────────────────────────────────────────────────────

describe('analytics navigation', () => {
  it('renders exactly the five tabs — no Reports tab, no nested report navigation', () => {
    renderAt('/analytics')
    const nav = screen.getByRole('tablist', { name: 'Analytics sections' })
    expect(nav).toBeTruthy()
    for (const label of ['Overview', 'Sales', 'Money', 'Inventory', 'Purchase']) {
      expect(screen.getByRole('tab', { name: label })).toBeTruthy()
    }
    expect(screen.queryByRole('tab', { name: 'Reports' })).toBeNull()
  })

  it('navigates between tabs and keeps the shared period state', async () => {
    renderAt('/analytics?period=month')
    await userEvent.click(screen.getByRole('tab', { name: 'Sales' }))
    await waitFor(() => expect(screen.getByText('Sales Register')).toBeTruthy())
    // The period survives the tab switch (URL-carried filter model).
    expect(screen.getByText('This Month')).toBeTruthy()
  })

  it('carries the active tab\u2019s identity and its Export action in the header', async () => {
    renderAt('/analytics/purchase')
    expect(screen.getByRole('heading', { name: 'Purchase' })).toBeTruthy()
    expect(screen.getByText('Understand supplier purchases, purchase costs, and outstanding amounts.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Export Purchase Register' })).toBeTruthy()
  })
})

// ── Filters ───────────────────────────────────────────────────────────────────

describe('shared filter behavior', () => {
  it('offers the four presets and shows custom date inputs only for Custom', async () => {
    renderAt('/analytics')
    const presetList = screen.getByRole('tablist', { name: 'Analytics period preset' })
    expect(presetList).toBeTruthy()
    expect(screen.queryByLabelText('From')).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Custom' }))
    expect(screen.getByLabelText('From')).toBeTruthy()
    expect(screen.getByLabelText('To')).toBeTruthy()
  })

  it('switching presets changes the resolved period shown on the page', async () => {
    renderAt('/analytics')
    // Default: the full-FY summary.
    expect(screen.getAllByText(/2026-04-01 → 2027-03-31/).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('tab', { name: 'This Month' }))
    await waitFor(() => {
      expect(screen.getAllByText(/2026-\d{2}-\d{2} → 2026-\d{2}-\d{2}/).length).toBeGreaterThan(0)
    })
  })
})

// ── KPI rendering + tables ───────────────────────────────────────────────────

describe('KPI and table rendering', () => {
  it('Overview renders the KPI cards and trend from the endpoint response', async () => {
    renderAt('/analytics')
    // KPI value: 35000 + 19500 = 54,500.00 — the Amount primitive renders
    // the whole part as its own span (tabular typographic split).
    expect((await screen.findAllByText('54,500')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Trade-In Value').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Business Trend').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Top Products').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Top Customers').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Attention').length).toBeGreaterThan(0)
  })

  it('Sales renders KPIs, the register rows and the trade-in sub-section', async () => {
    renderAt('/analytics/sales')
    expect((await screen.findAllByText('Sales Register')).length).toBeGreaterThan(0)
    // Registers render on desktop AND mobile card layouts from one row set.
    expect(screen.getAllByText('SAL-2026-27-0001').length).toBeGreaterThan(0)
    expect(screen.getAllByText('SAL-2026-27-0002').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Trade-In Performance').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/19,500\.00/).length).toBeGreaterThan(0) // s2 total
    // Cancelled-exclusion footnote.
    expect(screen.getAllByText(/Cancelled invoices are excluded from analytics/).length).toBeGreaterThan(0)
  })

  it('Money renders the payment method breakdown with the cash fallback label', async () => {
    renderAt('/analytics/money')
    expect((await screen.findAllByText('Payment Methods')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('UPI').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Cash').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Payment Register').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Outstanding Customers').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Receivables Ageing').length).toBeGreaterThan(0)
  })

  it('Inventory renders the current stock KPIs and the register', async () => {
    renderAt('/analytics/inventory')
    expect((await screen.findAllByText('Inventory Register')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Samsung Galaxy S23').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Vivo V25').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Stock Composition').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Brand Distribution').length).toBeGreaterThan(0)
  })
})

// ── The Purchase tab ─────────────────────────────────────────────────────────

describe('the Purchase analytics tab', () => {
  it('renders the three summary cards with the agreed financial semantics', async () => {
    renderAt('/analytics/purchase')
    expect((await screen.findAllByText('Purchase Value')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Paid').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Outstanding').length).toBeGreaterThan(0)
    // Purchase Value: 100000 + 91000 + 24000 = 215,000 (virtual bills excluded).
    expect((await screen.findAllByText('2,15,000')).length).toBeGreaterThan(0)
    // Paid describes the CURRENT state of the included bills — never
    // "money paid during the period".
    expect(screen.getAllByText(/already paid on these bills/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/still owed on these bills/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/supplier bills dated in period/).length).toBeGreaterThan(0)
  })

  it('renders the one purchase trend chart', async () => {
    renderAt('/analytics/purchase')
    expect((await screen.findAllByText('Purchase Trend')).length).toBeGreaterThan(0)
    // No decorative extra charts.
    expect(screen.queryByText('Supplier Trend')).toBeNull()
  })

  it('renders the Purchase Register with the eight columns and real rows', async () => {
    renderAt('/analytics/purchase')
    expect((await screen.findAllByText('Purchase Register')).length).toBeGreaterThan(0)
    for (const header of ['Purchase Bill No.', 'Date', 'Supplier', 'Items', 'Total Amount', 'Paid', 'Balance', 'Status']) {
      expect(screen.getAllByText(header).length).toBeGreaterThan(0)
    }
    // The register's rows: three real bills (newest first).
    expect(screen.getAllByText('PUR-2026-27-0004').length).toBeGreaterThan(0)
    expect(screen.getAllByText('PUR-2026-27-0002').length).toBeGreaterThan(0)
    expect(screen.getAllByText('PUR-2026-27-0001').length).toBeGreaterThan(0)
    // Multi-device item names are joined readably.
    expect(screen.getAllByText(/Poco X6 5G, Samsung Galaxy M14/).length).toBeGreaterThan(0)
    // The virtual trade-in bills never appear (server-excluded).
    expect(screen.queryByText('PUR-TRD-2026-27-0003')).toBeNull()
    expect(screen.queryByText('PUR-TRD-2026-27-0005')).toBeNull()
    // Exclusion footnote: the internal-acquisition count with grammatically
    // correct plural wording.
    expect(screen.getAllByText(/trade-in acquisition and recovery bills are excluded/).length).toBeGreaterThan(0)
    expect(screen.getByText(/2 internal acquisition records in this period/)).toBeTruthy()
    expect(screen.queryByText(/2 internal acquisition record in this period/)).toBeNull()
  })

  it('words the footer in the singular for exactly one excluded internal acquisition record', async () => {
    // Variant response: only ONE internal acquisition record in the period.
    analytics.purchase = {
      ...tabState(purchaseFixture),
      data: {
        ...purchaseFixture,
        metrics: { ...purchaseFixture.metrics, virtualBillCount: 1 },
      },
    }
    renderAt('/analytics/purchase')
    await screen.findAllByText('PUR-2026-27-0001')
    expect(screen.getByText(/1 internal acquisition record in this period/)).toBeTruthy()
    expect(screen.queryByText(/1 internal acquisition records in this period/)).toBeNull()
  })

  it('links each record to the existing purchase-detail workflow', async () => {
    renderAt('/analytics/purchase')
    await screen.findAllByText('PUR-2026-27-0001')
    const link = screen.getAllByRole('link', { name: /PUR-2026-27-0001/ })[0]
    expect(link.getAttribute('href')).toBe('/purchases/p1')
  })

  it('searches and filters the register by supplier and payment status', async () => {
    renderAt('/analytics/purchase')
    await screen.findAllByText('PUR-2026-27-0001')
    // Search narrows by bill number.
    const search = screen.getByPlaceholderText('Search bill no., supplier or item…')
    await userEvent.type(search, '0002')
    await waitFor(() => expect(screen.queryByText('PUR-2026-27-0001')).toBeNull())
    expect(screen.getAllByText('PUR-2026-27-0002').length).toBeGreaterThan(0)
    await userEvent.clear(search)
    await waitFor(() => expect(screen.getAllByText('PUR-2026-27-0001').length).toBeGreaterThan(0))

    // The supplier filter narrows to that supplier's bills (custom dropdown:
    // open the trigger, then pick the option from the portal list).
    await userEvent.click(screen.getByRole('button', { name: /All suppliers/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Gupta Electronics' }))
    await waitFor(() => expect(screen.queryByText('PUR-2026-27-0001')).toBeNull())
    expect(screen.getAllByText('PUR-2026-27-0004').length).toBeGreaterThan(0)
    // Reset the supplier filter.
    await userEvent.click(screen.getByRole('button', { name: /Gupta Electronics/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'All suppliers' }))
    await waitFor(() => expect(screen.getAllByText('PUR-2026-27-0001').length).toBeGreaterThan(0))

    // The status filter narrows by payment state.
    await userEvent.click(screen.getByRole('button', { name: /All statuses/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Unpaid' }))
    await waitFor(() => expect(screen.queryByText('PUR-2026-27-0001')).toBeNull())
    expect(screen.getAllByText('PUR-2026-27-0004').length).toBeGreaterThan(0)
  })
})

// ── Loading / empty / error states ────────────────────────────────────────────

describe('loading, empty and error states', () => {
  it('renders the real shell while the dataset pends (values skeletonize, never the page)', () => {
    analytics.overview = { ...tabState(undefined), data: undefined, isLoading: true }
    const { container } = renderAt('/analytics')
    // The REAL KPI cards render immediately — labels and card containers are
    // static UI (the old whole-tab skeleton replaced all of this).
    for (const label of ['Payments In', 'Payments Out', 'Receivables', 'Payables', 'Inventory Value', 'Trade-In Value']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    // The real section cards render with their titles.
    expect(screen.getByText('Business Trend')).toBeTruthy()
    expect(screen.getByText('Top Products')).toBeTruthy()
    expect(screen.getByText('Top Customers')).toBeTruthy()
    expect(screen.getByText('Attention')).toBeTruthy()
    // Only the value/plot slots hold placeholder geometry, and the loading
    // surfaces carry aria-busy (one per surface, never per bar).
    expect(container.querySelectorAll('.skeleton-bar').length).toBeGreaterThanOrEqual(8)
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy()
  })

  it('renders the Purchase register CONTROLS while the dataset pends', () => {
    analytics.purchase = { ...tabState(undefined), data: undefined, isLoading: true }
    const { container } = renderAt('/analytics/purchase')
    // The register controls (search / supplier / status / sort) are static
    // UI and render from the first frame — the old page hid them until the
    // dataset landed.
    expect(screen.getByPlaceholderText('Search bill no., supplier or item…')).toBeTruthy()
    expect(screen.getByRole('button', { name: /All suppliers/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /All statuses/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Newest first/ })).toBeTruthy()
    // The register header and the summary-card labels are real.
    expect(screen.getByText('Purchase Register')).toBeTruthy()
    expect(screen.getByText('Purchase Value')).toBeTruthy()
    // The rows region waits: skeleton rows, and no false empty message.
    expect(container.querySelectorAll('tbody .skeleton-bar').length).toBeGreaterThan(0)
    expect(screen.queryByText(/No qualifying supplier purchase bills in this period/)).toBeNull()
  })

  it('shows the actionable error state with retry on failure', async () => {
    analytics.overview = { ...tabState(undefined), data: undefined, isError: true }
    renderAt('/analytics')
    expect(screen.getByText("Couldn't load analytics")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(analytics.overview.refetch).toHaveBeenCalled()
  })

  it('explains when the period has no business data', async () => {
    analytics.mode = 'empty'
    renderAt('/analytics?period=custom&from=2026-04-01&to=2026-04-02')
    expect(await screen.findAllByText('Top Products')).not.toHaveProperty('length', 0)
    expect(screen.getAllByText('No products sold in this period.').length).toBeGreaterThan(0)
    expect(screen.getAllByText('No customers with sales in this period.').length).toBeGreaterThan(0)
  })

  it('explains the empty register state on the Purchase tab', async () => {
    analytics.mode = 'empty'
    renderAt('/analytics/purchase?period=custom&from=2026-04-01&to=2026-04-02')
    expect((await screen.findAllByText(/No qualifying supplier purchase bills in this period/)).length).toBeGreaterThan(0)
  })
})

// ── The Analytics Overview Attention card (the canonical alert groups) ───────

describe('the Analytics Overview Attention card', () => {
  it('renders the quiet empty state when no alert groups exist', async () => {
    alertsGroupsState.groups = []
    renderAt('/analytics')
    expect(await screen.findByText('Attention')).toBeTruthy()
    expect(screen.getByText('Nothing needs attention right now.')).toBeTruthy()
  })

  it('renders the server-prepared groups with counts and exact totals', async () => {
    alertsGroupsState.groups = [
      {
        key: 'overdue-receivables',
        title: 'Overdue receivables',
        count: 2,
        unreadCount: 1,
        highestSeverity: 'warning',
        totalAmount: '47,500.00 Rs.',
        currency: 'INR',
        actionType: 'sales_page',
      },
    ]
    renderAt('/analytics')
    expect(await screen.findByText('Attention')).toBeTruthy()
    expect(screen.getByText('Overdue receivables')).toBeTruthy()
    expect(screen.getByText(/2 items/)).toBeTruthy()
    expect(screen.getByText(/47,500\.00 Rs\./)).toBeTruthy()
    expect(screen.getByRole('link', { name: /Overdue receivables/ }).getAttribute('href')).toBe('/sales')
  })
})

// ── The ONE shared export dialog ─────────────────────────────────────────────

describe('the shared export dialog', () => {
  it('every tab exposes its Export action opening the same dialog with the right report', async () => {
    for (const [path, title] of [
      ['/analytics', 'Export Business Summary'],
      ['/analytics/sales', 'Export Sales Register'],
      ['/analytics/money', 'Export Money Register'],
      ['/analytics/inventory', 'Export Current Inventory Snapshot'],
      ['/analytics/purchase', 'Export Purchase Register'],
    ] as const) {
      const { unmount } = renderAt(path)
      await screen.findAllByText('Period')
      fireEvent.click(screen.getByRole('button', { name: /^Export/ }))
      expect(await screen.findByText(title)).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Export Excel' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
      unmount()
    }
  })

  it('offers the agreed period presets with From/To dates', async () => {
    renderAt('/analytics/sales')
    await screen.findAllByText('Sales Register')
    fireEvent.click(screen.getByRole('button', { name: 'Export Sales Register' }))
    const dialog = await screen.findByRole('dialog', { name: 'Export Sales Register' })
    const presets = within(dialog).getByRole('tablist', { name: 'Export period preset' })
    expect(presets).toBeTruthy()
    for (const label of ['This Month', 'Last Month', 'Financial Year', 'Custom Period']) {
      expect(within(dialog).getByRole('tab', { name: label })).toBeTruthy()
    }
    // The From/To dates are always visible.
    expect(within(dialog).getByLabelText('From date')).toBeTruthy()
    expect(within(dialog).getByLabelText('To date')).toBeTruthy()
  })

  it('defaults to the workspace\u2019s current period (Financial Year)', async () => {
    renderAt('/analytics/sales')
    await screen.findAllByText('Sales Register')
    fireEvent.click(screen.getByRole('button', { name: 'Export Sales Register' }))
    const dialog = await screen.findByRole('dialog', { name: 'Export Sales Register' })
    // The workspace default preset (fy) maps to the dialog's Financial Year.
    expect(within(dialog).getByRole('tab', { name: 'Financial Year' }).getAttribute('aria-selected')).toBe('true')
    // The resolved range matches the FY — shown explicitly in the dialog.
    expect(within(dialog).getByText(/1 Apr 2026 – 31 Mar 2027/)).toBeTruthy()
  })

  it('cancelling or closing the dialog never starts an export', async () => {
    renderAt('/analytics/sales')
    await screen.findAllByText('Sales Register')
    fireEvent.click(screen.getByRole('button', { name: 'Export Sales Register' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(exportMocks.exportReport).not.toHaveBeenCalled()
    // Re-open, then dismiss with Escape.
    fireEvent.click(screen.getByRole('button', { name: 'Export Sales Register' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(exportMocks.exportReport).not.toHaveBeenCalled())
  })

  it('exports through the shared export action with the report, FY and validated period', async () => {
    renderAt('/analytics/sales')
    await screen.findAllByText('Sales Register')
    fireEvent.click(screen.getByRole('button', { name: 'Export Sales Register' }))
    await userEvent.click(screen.getByRole('button', { name: 'Export Excel' }))
    await waitFor(() => expect(exportMocks.exportReport).toHaveBeenCalledTimes(1))
    const [id, input] = exportMocks.exportReport.mock.calls[0]
    expect(id).toBe('sales-register')
    // The selected financial year + the validated, inclusive FY preset drive
    // the server-side workbook and its filename.
    expect(input.fyId).toBe('fy1')
    expect(input.preset).toBe('financial-year')
    expect(input.fy).toEqual({ start_date: '2026-04-01', end_date: '2027-03-31' })
  })

  it('Inventory offers BOTH export scopes through the same dialog', async () => {
    renderAt('/analytics/inventory')
    await screen.findAllByText('Inventory Register')
    fireEvent.click(screen.getByRole('button', { name: 'Export Current Inventory Snapshot' }))
    expect(await screen.findByText('Export Current Inventory Snapshot')).toBeTruthy()

    // Snapshot scope: explicit As of date, no period presets.
    expect(screen.getByText(/as of/)).toBeTruthy()
    expect(screen.queryByRole('tablist', { name: 'Export period preset' })).toBeNull()

    // Switch to the Acquisitions scope — the period presets appear.
    await userEvent.click(screen.getByRole('tab', { name: 'Acquisitions' }))
    expect(await screen.findByText('Export Inventory Acquisitions')).toBeTruthy()
    expect(screen.getByRole('tablist', { name: 'Export period preset' })).toBeTruthy()

    // And export it.
    await userEvent.click(screen.getByRole('button', { name: 'Export Excel' }))
    await waitFor(() => expect(exportMocks.exportReport).toHaveBeenCalledWith('inventory-acquisitions', expect.anything()))
  })

  it('switching presets moves the date fields and stays exportable', async () => {
    renderAt('/analytics/sales?period=custom&from=2026-04-01&to=2026-04-02')
    await screen.findAllByText('Sales Register')
    fireEvent.click(screen.getByRole('button', { name: 'Export Sales Register' }))
    const dialog = await screen.findByRole('dialog', { name: 'Export Sales Register' })
    // Opens on the workspace's custom period (not a silently different range).
    expect(within(dialog).getByRole('tab', { name: 'Custom Period' }).getAttribute('aria-selected')).toBe('true')
    const from = within(dialog).getByLabelText('From date') as HTMLInputElement
    expect(from.value).toBe('2026-04-01')
    // Selecting This Month switches the preset and re-seeds the dates.
    await userEvent.click(within(dialog).getByRole('tab', { name: 'This Month' }))
    await waitFor(() => expect(within(dialog).getByRole('tab', { name: 'This Month' }).getAttribute('aria-selected')).toBe('true'))
    expect(within(dialog).getByRole('button', { name: 'Export Excel' }).hasAttribute('disabled')).toBe(false)
  })
})
