// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * DashboardPage — loading-state contract (the coordinated skeleton mandate).
 *
 * The page shell renders from frame 1: the "Overview" title, the FY subtitle
 * slot and the three action buttons (New Sale / New Purchase / Add Stock —
 * none of them needs dashboard data). Under the backend-authoritative FY
 * architecture there is NO FinancialYearProvider and NO discovery gate:
 * the dashboard read fires IMMEDIATELY with the URL-derived `fy` (null for
 * normal operation — the backend resolves the single open year itself), and
 * the page derives `isReadOnly` + the FY label from the response's `fy`
 * echo (FYContext). The four metric cards and the two lower cards are REAL
 * card containers whose VALUE slots skeletonize while the dashboard read
 * pends — never a whole-page skeleton replacement.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import DashboardPage from '@/pages/dashboard/DashboardPage'

// ── Feature mocks ────────────────────────────────────────────────────────────

const dashboardQueryMock = vi.hoisted(() => ({
  data: null as unknown,
  isLoading: false,
  isFetching: false,
}))

/** Records the `fy` argument every useDashboardData call received. */
const dashboardCalls = vi.hoisted(() => [] as Array<string | null>)

vi.mock('@/features/dashboard/api', () => ({
  RECENT_ACTIVITY_LIMIT: 5,
  // NEW contract: useDashboardData(fy: string | null) — `fy` is the
  // URL-derived historical id (null for normal operation; the backend
  // resolves the open year itself). The hook fires immediately (no
  // enabled gate, no prior FY discovery fetch) and the response carries
  // the resolved `fy` echo.
  useDashboardData: (fy: string | null) => {
    dashboardCalls.push(fy)
    return dashboardQueryMock
  },
}))

// ── Fixtures ─────────────────────────────────────────────────────────────────

/** The backend's resolved-FY echo for the open year (writable). */
const OPEN_FY_ECHO = {
  id: 'fy-1',
  start_date: '2027-04-01',
  end_date: '2028-03-31',
  status: 'open',
  readOnly: false,
  label: '2027-28',
}

/** The closed historical year's echo (read-only; the deliberate ?fy= pick). */
const CLOSED_FY_ECHO = {
  id: 'fy-0',
  start_date: '2026-04-01',
  end_date: '2027-03-31',
  status: 'closed',
  readOnly: true,
  explicit: true,
  label: '2026-27',
}

const METRICS = {
  inStockCount: 42,
  totalStockValue: 100000,
  totalStockSellingValue: 125000,
  stockPotentialMargin: 25000,
  todaySales: 500,
  thisMonthSales: 1234,
  todayPurchases: 0,
  thisMonthPurchases: 700,
  totalDuesToReceive: 800,
  totalPayables: 0,
}

const LOADED_DATA = {
  fy: OPEN_FY_ECHO,
  metrics: METRICS,
  recentActivity: [],
}

const LOADED_DATA_CLOSED = {
  fy: CLOSED_FY_ECHO,
  metrics: METRICS,
  recentActivity: [],
}

function renderPage(path = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DashboardPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  dashboardCalls.length = 0
  dashboardQueryMock.data = null
  dashboardQueryMock.isLoading = false
  dashboardQueryMock.isFetching = false
})

// ── Tests ────────────────────────────────────────────────────────────────────

describe('DashboardPage — the read fires immediately (no FY gate)', () => {
  it('sends NO fy for normal operation — the hook receives null and runs from frame 1', () => {
    renderPage()
    // The backend-authoritative contract: normal requests carry NO fy —
    // the hook was called exactly once, with null, immediately.
    expect(dashboardCalls).toEqual([null])
  })

  it('passes the URL-derived historical fy (?fy=) to the hook', () => {
    renderPage('/dashboard?fy=fy-0')
    // The ONLY time fy is non-null: a deliberate historical browse.
    expect(dashboardCalls).toEqual(['fy-0'])
  })
})

describe('DashboardPage — static chrome renders while data pends', () => {
  it('renders the title, FY subtitle slot and the action trio (real links) while the dashboard read pends', () => {
    dashboardQueryMock.isLoading = true
    renderPage()
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()
    // No FY echo yet — the subtitle slot shows the quiet placeholder.
    expect(screen.getByText(/FY —/)).toBeTruthy()
    // The trio never waits for dashboard data (read-only is decided by the
    // response's fy echo, not by a pending provider) — they are the real,
    // enabled links from the first frame.
    for (const name of ['New Sale', 'New Purchase', 'Add Stock']) {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement
      expect(button.disabled).toBe(false)
    }
    // The pending read holds VALUE placeholders, not a page replacement.
    expect(document.querySelectorAll('.skeleton-bar').length).toBeGreaterThan(0)
  })

  it('renders the real metric cards + both lower cards with VALUE placeholders while the dashboard read pends', () => {
    dashboardQueryMock.isLoading = true
    renderPage()
    for (const name of ['New Sale', 'New Purchase', 'Add Stock']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false)
    }
    // The four metric cards render their real labels + captions…
    for (const label of ['Sales', 'Purchases', 'To Receive', 'To Pay']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    expect(screen.getAllByText('This month').length).toBe(4)
    // …as do both lower cards' headings and the stock tiles' labels…
    expect(screen.getByText('Stock Overview')).toBeTruthy()
    expect(screen.getByText('Recent Activity')).toBeTruthy()
    expect(screen.getByText('Cost Value')).toBeTruthy()
    expect(screen.getByText('Potential Margin')).toBeTruthy()
    // …while only the VALUES are placeholder bars.
    expect(document.querySelectorAll('.skeleton-bar').length).toBeGreaterThan(0)
  })

  it('fills every value once the dashboard read resolves (no placeholders remain)', () => {
    dashboardQueryMock.data = LOADED_DATA
    renderPage()
    // Real amounts render (the Amount primitive's whole-rupees part)…
    expect(screen.getByText('1,234')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
    // …and no placeholder bars remain anywhere on the page.
    expect(document.querySelector('.skeleton-bar')).toBeNull()
    // The empty-activity state renders as content, not as a placeholder.
    expect(screen.getByText('No activity in this financial year yet.')).toBeTruthy()
    // The FY label comes straight from the response's fy echo (the backend's
    // label convention) — no client-side FY formatting, no discovery fetch.
    expect(screen.getByText('FY 2027-28')).toBeTruthy()
    expect(screen.queryByText(/Read only/)).toBeNull()
  })

  it('renders the read-only pair (no Add Stock) when the response fy echo reports a CLOSED year', () => {
    // The backend echo is authoritative: a closed year is read-only no
    // matter what the URL says — the page derives the mode from data.fy.
    dashboardQueryMock.data = LOADED_DATA_CLOSED
    renderPage()
    expect((screen.getByRole('button', { name: 'New Sale' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Add Stock' })).toBeNull()
    expect(screen.getByText(/Read only/)).toBeTruthy()
    // The closed year's label also comes from the echo (rendered with the
    // read-only suffix in the same subtitle).
    expect(screen.getByText(/FY 2026-27/)).toBeTruthy()
  })
})
