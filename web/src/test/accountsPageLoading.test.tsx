// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AccountsPage — loading-state contract (the coordinated skeleton mandate).
 *
 * The page's static chrome (title, description, the three header action
 * buttons) renders from frame 1; each region waits ONLY on the query that
 * feeds it:
 *
 *   - header buttons: Add Funds / Transfer need BOTH an open year and the
 *     accounts directory (their dialogs pick from it) — disabled while
 *     either pends; Add Account needs neither;
 *   - the account-card GRID waits on the accounts directory alone —
 *     pending cards render the REAL card structure with quiet value bars
 *     (icon tile, name, balance, ONE chip-cluster bar) and REAL disabled
 *     action buttons / labels (never anonymous button-shaped bars);
 *   - within a loaded card, the balance value and the mode chips
 *     skeletonize individually while their own queries pend;
 *   - the no-open-year notice never flashes while the balances summary
 *     (whose response echoes the resolved FYContext) is still resolving.
 *
 * Backend-authoritative data architecture: the FY context is the SUMMARY
 * response's echo (useAccountBalances(fy) → { balances, fy }); normal
 * operation carries fy = null (the backend resolves the open year) and
 * the historical ?fy= URL intent comes from useHistoricalFY.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import AccountsPage from '@/pages/accounts/AccountsPage'

// ── Provider / feature mocks ────────────────────────────────────────────────

// The URL-derived historical context (the ONLY FY source the page reads).
// Normal operation: fy = null — the backend resolves the open year itself
// and echoes it in the summary response (the fixture's FY_ECHO below).
vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({
    fy: null,
    isHistorical: false,
    enterHistorical: vi.fn(),
    returnToCurrent: vi.fn(),
  }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))

const accountsQueryMock = vi.hoisted(() => ({ data: null as unknown, isLoading: true }))
const modesQueryMock = vi.hoisted(() => ({ data: null as unknown, isLoading: true }))
const balancesQueryMock = vi.hoisted(() => ({ data: null as unknown, isLoading: true }))

vi.mock('@/features/accounts/api', () => ({
  useBankAccounts: () => accountsQueryMock,
  usePaymentModes: () => modesQueryMock,
  useAccountBalances: (_fy: string | null) => balancesQueryMock,
  getTransactionLabel: (refType: string) => refType,
  getTransactionColor: () => ({ bg: '', text: '', badge: '' }),
  clampToFinancialYear: () => '2027-04-01',
  formatINR: (val: number) => val.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
  fetchAccountHistory: async () => [],
}))

vi.mock('@/features/accounts/mutations', () => ({
  addFunds: vi.fn(),
  transferFunds: vi.fn(),
}))

vi.mock('@/features/invalidate', () => ({
  invalidateBanking: vi.fn(),
  invalidateAccountFunds: vi.fn(),
}))

vi.mock('@/platform/api/client', () => ({
  apiFetch: vi.fn(),
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({
    toast: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    remove: vi.fn(),
  }),
}))


/** The summary response's resolved-FY echo (the ONLY FY source the page
 *  reads under the backend-authoritative architecture). */
const FY_ECHO = {
  id: 'fy-1',
  start_date: '2027-04-01',
  end_date: '2028-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2027–28',
}

const ACCOUNTS = [
  { id: 'acc-cash', name: 'Cash Box', is_cash: true },
  { id: 'acc-hdfc', name: 'HDFC Current', is_cash: false },
]

const MODES = [{ id: 'mode-1', bank_account_id: 'acc-hdfc', name: 'UPI' }]

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return render(<AccountsPage />, { wrapper })
}

beforeEach(() => {
  // The genuine boot state: every banking query (and the FY-echo-carrying
  // balances summary) is in flight. The historical URL context is normal
  // operation (fy = null) — there is no FY provider to wait for.
  accountsQueryMock.data = null
  accountsQueryMock.isLoading = true
  modesQueryMock.data = null
  modesQueryMock.isLoading = true
  balancesQueryMock.data = null
  balancesQueryMock.isLoading = true
})

// ── Tests ───────────────────────────────────────────────────────────────────

describe('AccountsPage — static chrome renders while queries pend', () => {
  it('renders the real header (title + description + action buttons) during the FY boot state', () => {
    renderPage()
    expect(screen.getByRole('heading', { name: 'Accounts' })).toBeTruthy()
    expect(
      screen.getByText('Bank accounts, balances, fund management and transactions'),
    ).toBeTruthy()
    // The money-movement actions render DISABLED (no open year, no directory
    // yet) — never hidden behind a whole-page skeleton. The header buttons +
    // the pending cards' REAL (disabled) buttons all render.
    const addFundsButtons = screen.getAllByRole('button', { name: /add funds/i }) as HTMLButtonElement[]
    const transferButtons = screen.getAllByRole('button', { name: /^transfer$/i }) as HTMLButtonElement[]
    // One page-header control + three pending-card controls.
    expect(addFundsButtons).toHaveLength(4)
    expect(transferButtons).toHaveLength(4)
    for (const b of [...addFundsButtons, ...transferButtons]) expect(b.disabled).toBe(true)
    // The no-open-year notice does NOT flash while the provider resolves.
    expect(screen.queryByText(/can only be recorded in the open financial year/i)).toBeNull()
  })

  it('shows all three header buttons once the summary echo resolves (Add Account enabled, directory still pending)', () => {
    // The resolved summary echo carries the open year — the money actions'
    // FY prerequisite. The accounts directory is still pending…
    balancesQueryMock.data = { balances: {}, fy: FY_ECHO }
    balancesQueryMock.isLoading = false
    // …so the money actions stay disabled…
    renderPage()
    const addFundsButtons = screen.getAllByRole('button', { name: /add funds/i }) as HTMLButtonElement[]
    const transferButtons = screen.getAllByRole('button', { name: /^transfer$/i }) as HTMLButtonElement[]
    for (const b of [...addFundsButtons, ...transferButtons]) expect(b.disabled).toBe(true)
    // …but Add Account needs no prerequisite data — it is offered immediately.
    const addAccount = screen.getByRole('button', { name: /add account/i }) as HTMLButtonElement
    expect(addAccount.disabled).toBe(false)
  })
})

describe('AccountsPage — the card grid waits on the accounts directory alone', () => {
  it('renders pending cards with the REAL card structure and quiet value bars', () => {
    balancesQueryMock.data = { balances: {}, fy: FY_ECHO }
    balancesQueryMock.isLoading = false
    renderPage()
    // Three placeholder cards…
    const chipsLabels = screen.getAllByText('Payment Modes')
    expect(chipsLabels.length).toBe(3)
    // …each with the REAL card chrome: the static caption, the three REAL
    // action buttons (disabled) and the modes label render as real controls.
    expect(screen.getAllByText('This FY balance')).toHaveLength(3)
    const addFundsButtons = screen.getAllByRole('button', { name: /add funds/i }) as HTMLButtonElement[]
    expect(addFundsButtons).toHaveLength(4) // page header + 3 cards
    expect(screen.getAllByRole('button', { name: /^history$/i })).toHaveLength(3)
    // Quiet value bars only — 3 cards × (icon tile, name, balance, one chip
    // cluster bar) = 12; never real rows, never anonymous button bars.
    expect(document.querySelectorAll('.skeleton-bar')).toHaveLength(12)
    expect(screen.queryByText('HDFC Current')).toBeNull()
    expect(screen.getByText('Loading accounts…')).toBeTruthy() // sr-only
  })

  it('renders real cards with their balances once the directory + summary resolve, with the mode chips still skeletonizing', () => {
    // Under the backend-authoritative contract the balance values arrive
    // WITH the summary echo ({ balances, fy }) — there is no separate
    // "balance pending" state once the summary lands; only the mode chips
    // (their own query) still skeletonize.
    balancesQueryMock.data = { balances: { 'acc-hdfc': 1500, 'acc-cash': 300 }, fy: FY_ECHO }
    balancesQueryMock.isLoading = false
    accountsQueryMock.data = ACCOUNTS
    accountsQueryMock.isLoading = false
    // modes still pending.
    renderPage()
    // The real card content (name, caption, per-card actions) renders…
    expect(screen.getByText('HDFC Current')).toBeTruthy()
    expect(screen.getByText('Cash Box')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^history$/i }).length).toBe(2)
    // …the balances render verbatim from the summary fold…
    expect(screen.getByText('1,500.00 Rs.')).toBeTruthy()
    expect(screen.getByText('300.00 Rs.')).toBeTruthy()
    // …while the mode chips stay placeholders.
    expect(document.querySelector('.skeleton-bar')).not.toBeNull()
  })

  it('fills the balance and chips once their queries resolve (no placeholders remain)', () => {
    accountsQueryMock.data = ACCOUNTS
    accountsQueryMock.isLoading = false
    modesQueryMock.data = MODES
    modesQueryMock.isLoading = false
    balancesQueryMock.data = { balances: { 'acc-hdfc': 1500, 'acc-cash': 300 }, fy: FY_ECHO }
    balancesQueryMock.isLoading = false
    renderPage()
    expect(screen.getByText('1,500.00 Rs.')).toBeTruthy()
    expect(screen.getByText('300.00 Rs.')).toBeTruthy()
    expect(screen.getByText('UPI')).toBeTruthy()
    expect(document.querySelector('.skeleton-bar')).toBeNull()
  })
})
