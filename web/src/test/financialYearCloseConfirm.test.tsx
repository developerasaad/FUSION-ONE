// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FinancialYearPage — the 3-state lifecycle UI contract (migration 0021).
 *
 * Pins the NEW financial-year page contract:
 *   - statuses render as the three lifecycle states (Upcoming / Open /
 *     Closed with its closed date) and the "Set default" action is GONE
 *     (the store pointer moves only through open_financial_year);
 *   - an OPEN year offers "Review & close": a readiness-review dialog
 *     (get_closing_readiness) that shows the findings grouped by severity
 *     and the close eligibility line. A not-yet-ended year surfaces the
 *     close_blocked_reason sentence and keeps Confirm Close disabled (the
 *     close RPC is never called);
 *   - a ready year enables Confirm Close, which calls closeFinancialYear
 *     with the year's id and shows the close-result summary (frozen
 *     receivables/payables, closing inventory, next year UPCOMING);
 *   - a CLOSED year offers the read-only closing-record viewer (persisted
 *     record facts + findings; no reopen action of any kind);
 *   - an UPCOMING year whose start date has arrived shows the owner-gated
 *     "Open year" action that calls openFinancialYear; one whose start date
 *     has NOT arrived shows no action at all.
 *
 * Determinism: no real clock is relied upon — the "arrived" fixture uses a
 * far-past start date (2024) and the "not arrived" fixture a far-future one
 * (2999), and every readiness output comes from the mocked RPC.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import FinancialYearPage from '@/pages/financial-year/FinancialYearPage'

// ── Provider / feature mocks ────────────────────────────────────────────────

const fyListMock = vi.hoisted(() => ({
  data: [] as Array<{
    id: string
    start_date: string
    end_date: string
    status: 'upcoming' | 'open' | 'closed'
    closed_at?: string | null
    closed_by?: string | null
  }>,
  refetch: vi.fn(),
}))
const sessionMock = vi.hoisted(() => ({ isOwner: true }))
const invalidateFinancialYearsMock = vi.hoisted(() => vi.fn())
const createFinancialYearMock = vi.hoisted(() => vi.fn())
const openFinancialYearMock = vi.hoisted(() => vi.fn())
const closeFinancialYearMock = vi.hoisted(() => vi.fn())
const fetchClosingReadinessMock = vi.hoisted(() => vi.fn())
const toastMock = vi.hoisted(() => ({
  toast: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => toastMock,
}))

vi.mock('@/features/financial-year/api', () => ({
  useFinancialYears: () => ({
    data: fyListMock.data,
    isLoading: false,
    isError: false,
    refetch: fyListMock.refetch,
  }),
}))

vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => sessionMock,
}))

vi.mock('@/features/invalidate', () => ({
  invalidateFinancialYears: invalidateFinancialYearsMock,
}))

vi.mock('@/features/financial-year/mutations', () => ({
  createFinancialYear: createFinancialYearMock,
  openFinancialYear: openFinancialYearMock,
  closeFinancialYear: closeFinancialYearMock,
  fetchClosingReadiness: fetchClosingReadinessMock,
}))

// ── Fixtures ─────────────────────────────────────────────────────────────────

const OPEN_FY = { id: 'fy-open', start_date: '2027-04-01', end_date: '2028-03-31', status: 'open' as const }
const UPCOMING_ARRIVED_FY = { id: 'fy-arrived', start_date: '2024-04-01', end_date: '2025-03-31', status: 'upcoming' as const }
const UPCOMING_FUTURE_FY = { id: 'fy-future', start_date: '2999-04-01', end_date: '3000-03-31', status: 'upcoming' as const }
const CLOSED_FY = {
  id: 'fy-closed',
  start_date: '2025-04-01',
  end_date: '2026-03-31',
  status: 'closed' as const,
  closed_at: '2026-10-12T18:33:00+05:30',
  closed_by: 'user-1',
}

// The same formatters the page uses — the tests stay robust to locale data.
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

const BLOCKED_READINESS = {
  fy: { id: 'fy-open', start_date: '2027-04-01', end_date: '2028-03-31', status: 'open' },
  status: 'open',
  can_close: false,
  close_blocked_reason: 'This financial year ends on 2028-03-31 — it cannot be closed before the end date has passed',
  findings: [
    { severity: 'blocking', code: 'SALE_TOTAL_MISMATCH', message: 'SAL-2027-28-0004: total does not equal the sum of its items', detail: null },
    { severity: 'warning', code: 'OPEN_PROFORMAS', message: '3 proforma invoices are still open', detail: null },
    { severity: 'info', code: 'OUTSTANDING_INVOICES', message: '2 customer invoices have amounts outstanding', detail: null },
  ],
  summary: { blocking: 1, warnings: 1, info: 1 },
  business_date: '2027-10-12',
}

const READY_READINESS = {
  ...BLOCKED_READINESS,
  can_close: true,
  close_blocked_reason: null,
  findings: [
    { severity: 'warning', code: 'OPEN_PROFORMAS', message: '3 proforma invoices are still open', detail: null },
    { severity: 'info', code: 'OUTSTANDING_INVOICES', message: '2 customer invoices have amounts outstanding', detail: null },
    { severity: 'info', code: 'BILL_NUMBER_GAPS', message: '1 gap in the sale bill-number sequence', detail: null },
  ],
  summary: { blocking: 0, warnings: 1, info: 2 },
}

const CLOSE_RESULT = {
  closing_id: 'closing-9',
  blocking: 0,
  warnings: 1,
  info: 2,
  total_receivables: 15000,
  total_payables: 8000,
  closing_inventory_count: 12,
  closing_inventory_value: 240000,
  next_financial_year_id: 'fy-next',
}

const CLOSING_RECORD = {
  id: 'closing-1',
  financial_year_id: 'fy-closed',
  closed_at: '2026-10-12T18:33:00+05:30',
  closed_by: 'user-1',
  total_receivables: 15000,
  total_payables: 8000,
  closing_inventory_count: 12,
  closing_inventory_value: 240000,
  blocking_error_count: 0,
  warning_count: 1,
  info_count: 2,
  sale_counter: 42,
  purchase_counter: 7,
  proforma_counter: 3,
  synthesized: false,
}

const CLOSED_READINESS = {
  fy: { id: 'fy-closed', start_date: '2025-04-01', end_date: '2026-03-31', status: 'closed' },
  status: 'closed',
  can_close: false,
  findings: [
    { severity: 'warning', code: 'NEGATIVE_ACCOUNT_BALANCE', message: 'Cash Box closed with a negative balance', detail: null },
    { severity: 'info', code: 'CLOSING_INVENTORY', message: '12 devices in closing inventory', detail: null },
  ],
  closing_record: CLOSING_RECORD,
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      {/* The page reads the historical-FY URL context (useSearchParams) and
          navigates on Browse — a Router context is required. */}
      <MemoryRouter>
        <FinancialYearPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  fyListMock.data = [OPEN_FY]
  fyListMock.refetch.mockReset()
  sessionMock.isOwner = true
  invalidateFinancialYearsMock.mockReset()
  createFinancialYearMock.mockReset()
  openFinancialYearMock.mockReset()
  closeFinancialYearMock.mockReset()
  fetchClosingReadinessMock.mockReset()
  toastMock.success.mockReset()
  toastMock.error.mockReset()
})

// ── Tests ────────────────────────────────────────────────────────────────────

describe('FinancialYearPage — 3-state lifecycle list', () => {
  it('renders the three lifecycle statuses (Upcoming / Open / Closed with its closed date)', () => {
    fyListMock.data = [OPEN_FY, UPCOMING_FUTURE_FY, CLOSED_FY]
    renderPage()

    // DataTable renders every row for both the desktop table and the mobile
    // card view — the badges appear twice each.
    expect(screen.getAllByText('Open').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Upcoming').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Closed').length).toBeGreaterThan(0)
    // The closed year surfaces its closed_at date…
    expect(screen.getAllByText(formatDate('2026-10-12T18:33:00+05:30')).length).toBeGreaterThan(0)
    // …and an upcoming year that has not arrived shows NO lifecycle action:
    // each actionable row renders twice (desktop + mobile card) and the
    // far-future upcoming year contributes nothing.
    expect(screen.queryByRole('button', { name: 'Open year' })).toBeNull()
    expect(screen.getAllByRole('button', { name: /review & close/i }).length).toBe(2)
    expect(screen.getAllByRole('button', { name: /view closing record/i }).length).toBe(2)
  })

  it('offers no "Set default" action anywhere (the pointer moves only through open_financial_year)', () => {
    fyListMock.data = [OPEN_FY, CLOSED_FY, UPCOMING_ARRIVED_FY]
    renderPage()

    expect(screen.queryByText(/set default/i)).toBeNull()
    expect(screen.queryByText('Default')).toBeNull()
  })
})

describe('FinancialYearPage — readiness review (open years)', () => {
  it('shows the findings and the block reason for a not-yet-ended open year, Confirm Close disabled', async () => {
    fyListMock.data = [OPEN_FY]
    fetchClosingReadinessMock.mockResolvedValue(BLOCKED_READINESS)
    renderPage()

    fireEvent.click(screen.getAllByRole('button', { name: /review & close/i })[0])

    const dialog = screen.getByRole('dialog', { name: 'Review & Close Financial Year' })
    // The eligibility line states the RPC's reason verbatim…
    await waitFor(() => {
      expect(dialog.textContent).toContain('cannot be closed before the end date has passed')
    })
    // …findings render grouped by severity with code + message…
    expect(dialog.textContent).toContain('Blocking')
    expect(dialog.textContent).toContain('Warnings')
    expect(dialog.textContent).toContain('Informational')
    expect(dialog.textContent).toContain('SALE_TOTAL_MISMATCH')
    expect(dialog.textContent).toContain('total does not equal the sum of its items')
    // …and the summary counts show.
    expect(dialog.textContent).toContain('1 blocking')
    // Confirm Close stays disabled while blocked — the RPC is never called.
    const confirm = within(dialog).getByRole('button', { name: /confirm close/i })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    expect(closeFinancialYearMock).not.toHaveBeenCalled()
  })

  it('enables Confirm Close for a ready year, calls closeFinancialYear, and shows the result summary', async () => {
    fyListMock.data = [OPEN_FY]
    fetchClosingReadinessMock.mockResolvedValue(READY_READINESS)
    closeFinancialYearMock.mockResolvedValue(CLOSE_RESULT)
    renderPage()

    fireEvent.click(screen.getAllByRole('button', { name: /review & close/i })[0])

    // A closable year shows "Ready to close" and an ENABLED Confirm Close.
    expect(await screen.findByText('Ready to close')).toBeTruthy()
    const confirm = await screen.findByRole('button', { name: /confirm close/i })
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(confirm)

    await waitFor(() => {
      expect(closeFinancialYearMock).toHaveBeenCalledWith('fy-open')
    })
    expect(invalidateFinancialYearsMock).toHaveBeenCalled()
    // The close flow refreshes the FY list through the page's refetch.
    expect(fyListMock.refetch).toHaveBeenCalled()

    // The success summary shows the close RESULT facts (never recomputed)…
    const dialog = screen.getByRole('dialog', { name: 'Review & Close Financial Year' })
    await waitFor(() => {
      expect(dialog.textContent).toContain('1 warning(s) and 2 informational note(s)')
      expect(dialog.textContent).toContain(`Receivables frozen at ₹${money(15000)}`)
      expect(dialog.textContent).toContain(`payables frozen at ₹${money(8000)}`)
      expect(dialog.textContent).toContain('12 devices')
      expect(dialog.textContent).toContain(`₹${money(240000)}`)
      expect(dialog.textContent).toContain('prepared as UPCOMING')
    })
    // …and the success toast fired.
    expect(toastMock.success).toHaveBeenCalled()
  })
})

describe('FinancialYearPage — closing-record viewer (closed years)', () => {
  it('shows the PERSISTED record facts and findings — read-only, no reopen of any kind', async () => {
    fyListMock.data = [CLOSED_FY]
    fetchClosingReadinessMock.mockResolvedValue(CLOSED_READINESS)
    renderPage()

    fireEvent.click(screen.getAllByRole('button', { name: /view closing record/i })[0])

    const dialog = screen.getByRole('dialog', { name: 'Closing Record' })
    await waitFor(() => {
      expect(dialog.textContent).toContain(formatDate('2026-10-12T18:33:00+05:30'))
      expect(dialog.textContent).toContain(`₹${money(15000)}`)
      expect(dialog.textContent).toContain(`₹${money(8000)}`)
      expect(dialog.textContent).toContain('12 devices')
      expect(dialog.textContent).toContain('42 sales')
      expect(dialog.textContent).toContain('NEGATIVE_ACCOUNT_BALANCE')
    })
    // Read-only viewer: no reopen action and no close action.
    expect(screen.queryByText(/reopen/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /confirm close/i })).toBeNull()
  })

  it('flags a migration-synthesized record with the honest explanatory note', async () => {
    fyListMock.data = [CLOSED_FY]
    fetchClosingReadinessMock.mockResolvedValue({
      ...CLOSED_READINESS,
      closing_record: { ...CLOSING_RECORD, synthesized: true, closed_by: null },
    })
    renderPage()

    fireEvent.click(screen.getAllByRole('button', { name: /view closing record/i })[0])

    expect(await screen.findByText(/synthesized by migration 0021 from live data/i)).toBeTruthy()
    expect(screen.getByText(/not fabricated/i).textContent).toContain(
      'the original close time and actor are unknown',
    )
  })
})

describe('FinancialYearPage — opening an upcoming year', () => {
  it('shows the owner-gated "Open year" action once the start date has arrived, and calls openFinancialYear', async () => {
    fyListMock.data = [UPCOMING_ARRIVED_FY, UPCOMING_FUTURE_FY]
    openFinancialYearMock.mockResolvedValue({
      financial_year_id: 'fy-arrived',
      status: 'open',
      accounts_applied: 5,
      already_open: false,
    })
    renderPage()

    // Only the arrived year carries the action (desktop + mobile = 2
    // renders); the far-future year shows none.
    expect(screen.getAllByRole('button', { name: 'Open year' }).length).toBe(2)

    fireEvent.click(screen.getAllByRole('button', { name: 'Open year' })[0])

    await waitFor(() => {
      expect(openFinancialYearMock).toHaveBeenCalledWith('fy-arrived')
    })
    expect(invalidateFinancialYearsMock).toHaveBeenCalled()
    expect(toastMock.success).toHaveBeenCalledWith(
      'Success',
      expect.stringContaining('opening balances applied from the closing record (5 accounts)'),
    )
  })

  it('hides the "Open year" action from non-owners', () => {
    sessionMock.isOwner = false
    fyListMock.data = [UPCOMING_ARRIVED_FY]
    renderPage()

    expect(screen.queryByRole('button', { name: 'Open year' })).toBeNull()
  })

  it('surfaces the RPC error message in a toast when opening fails', async () => {
    fyListMock.data = [UPCOMING_ARRIVED_FY]
    openFinancialYearMock.mockRejectedValue(
      new Error('Another financial year is already open — close it before opening this one'),
    )
    renderPage()

    fireEvent.click(screen.getAllByRole('button', { name: 'Open year' })[0])

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        'Could not open financial year',
        'Another financial year is already open — close it before opening this one',
      )
    })
  })
})
