// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Editor pending-state contracts (the loading-state mandate).
 *
 * The smallest component actually waiting for data owns the loading state:
 *
 *   - EditSalePage: while the shared sale-detail query pends (genuine first
 *     load only — arriving from the invoice view is a cache hit), the REAL
 *     form renders immediately: header + back button + field labels are
 *     static UI, inputs render disabled with empty values, the item list
 *     holds skeleton rows in the real geometry, the totals values are
 *     placeholder slots, and Save stays unavailable. When the row arrives
 *     the page's init effect seeds the form (the kept mechanism).
 *   - NewSalePage: the form is NEVER blocked on the payment metadata — the
 *     bank/mode queries feed only the two payment selects, which render
 *     disabled with a "Loading…" placeholder until they land; every other
 *     field is live from frame 1.
 *   - EditProformaPage: the REAL editor renders from the first frame, held
 *     read-only by a <fieldset disabled> while the quotation row resolves;
 *     the remount key re-runs the editor's `initial` seeding the moment the
 *     row arrives (and never for a background refetch of the same id).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'

// ── Shared fixtures ──────────────────────────────────────────────────────────

const FY = { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open' as const }

const SALE_DETAIL = {
  sale: {
    id: 's1',
    bill_number: 'SAL-2026-27-0001',
    date: '2026-10-07',
    discount: 500,
    paid: 5000,
    due: 14500,
    final_total: 19500,
    financial_year_id: FY.id,
    status: 'active',
    parties: { name: 'Priya Verma', number: '919876543210' },
  },
  items: [
    {
      id: 'si-1',
      inventory_item_id: 'inv-1',
      sold_price: 19500,
      inventory_items: {
        id: 'inv-1',
        brand: 'Apple',
        model: 'iPhone 13',
        imei: '123456789012345',
        ram_rom: '8/128',
        color: 'Blue',
        base_selling_price: 22000,
      },
    },
  ],
  tradeIns: [],
}

const PROFORMA_EDIT_VIEW = {
  proforma: {
    id: 'pro-1',
    bill_number: 'PRO-2026-27-0001',
    date: '2026-06-15',
    discount: 500,
    financial_year_id: FY.id,
    party_id: 'party-1',
    status: 'active',
    parties: { name: 'Acme', number: null, address: null },
    total: 50000,
    final_total: 49500,
    trade_in_credit: 0,
  },
  items: [
    {
      id: 'pi-1',
      description: null,
      qty: 1,
      rate: 50000,
      discount: 0,
      value: 50000,
      inventory_item_id: 'inv-1',
      inventory_items: { id: 'inv-1', brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/256', color: 'Black', base_selling_price: 50000, status: 'in_stock' },
    },
    {
      id: 'pi-2',
      description: 'Screen guard',
      qty: 1,
      rate: 1200,
      discount: 0,
      value: 1200,
      inventory_item_id: null,
      inventory_items: null,
    },
  ],
  tradeIns: [
    { id: 'pti-1', description: 'Old Samsung', qty: 1, rate: 5000, value: 5000 },
  ],
  fy: FY,
}

// ── Shared mocks ─────────────────────────────────────────────────────────────

const toastMock = vi.hoisted(() => ({ toast: vi.fn(), success: vi.fn(), error: vi.fn(), remove: vi.fn() }))
const saleDetailState = vi.hoisted(() => ({
  data: undefined as unknown,
  isLoading: true as boolean,
  isError: false as boolean,
  refetch: vi.fn(),
}))
const proformaEditState = vi.hoisted(() => ({
  data: undefined as unknown,
  isLoading: true as boolean,
  isError: false as boolean,
  refetch: vi.fn(),
}))
/** The payment metadata — pends for the New Sale case. */
const accountsState = vi.hoisted(() => ({
  banks: { data: [] as unknown[], isLoading: true },
  modes: { data: [] as unknown[], isLoading: true },
}))

vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => toastMock }))
vi.mock('@/features/invalidate', () => ({
  invalidateSales: vi.fn().mockResolvedValue(undefined),
  invalidateInventory: vi.fn().mockResolvedValue(undefined),
  invalidateParties: vi.fn().mockResolvedValue(undefined),
  invalidateProformas: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/features/sales/api', () => ({ useSaleDetail: () => saleDetailState, useSaleEditView: () => saleDetailState }))
vi.mock('@/features/sales/mutations', () => ({ updateSale: vi.fn(), createSale: vi.fn() }))
// The proforma api mock deliberately exposes ONLY the edit-view hook: the
// editor page must consume the EDITABLE representation — if it ever
// regressed to seeding from the compact detail (which carries no
// per-line rows), this import would fail loudly.
vi.mock('@/features/proformas/api', () => ({ useProformaEditView: () => proformaEditState }))
vi.mock('@/features/proformas/mutations', () => ({ updateProforma: vi.fn(), createProforma: vi.fn() }))
vi.mock('@/features/accounts/api', () => ({
  useBankAccounts: () => accountsState.banks,
  usePaymentModes: () => accountsState.modes,
}))
vi.mock('@/components/parties/PartyFormModal', () => ({ PartyFormModal: () => null }))
vi.mock('@/components/parties/PartyCombobox', () => ({
  PartyCombobox: ({ value }: { value: string }) => <input aria-label="Customer" value={value} readOnly />,
}))
vi.mock('@/components/inventory/StockSearchField', () => ({
  StockSearchField: () => <input aria-label="Stock search" placeholder="stock-search" readOnly />,
}))

function freshClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** Render one editor page at its route (the back buttons need real routes). */
function renderPage(path: string, page: ReactElement) {
  return render(
    <QueryClientProvider client={freshClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/sales" element={<div data-testid="sales-list" />} />
          <Route path="/sales/new" element={page} />
          <Route path="/sales/:id" element={<div data-testid="sale-detail" />} />
          <Route path="/sales/:id/edit" element={page} />
          <Route path="/proformas/:id" element={<div data-testid="proforma-detail" />} />
          <Route path="/proformas/:id/edit" element={page} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  saleDetailState.data = undefined
  saleDetailState.isLoading = true
  saleDetailState.isError = false
  proformaEditState.data = undefined
  proformaEditState.isLoading = true
  proformaEditState.isError = false
  accountsState.banks = { data: [], isLoading: true }
  accountsState.modes = { data: [], isLoading: true }
})

// ── EditSalePage — the real form while the detail pends ─────────────────────

describe('EditSalePage — pending detail query', () => {
  it('renders the real header, field labels and Save/Cancel while the detail pends; inputs disabled, values skeletonized', async () => {
    const { default: EditSalePage } = await import('@/pages/sales/EditSalePage')
    const { container } = renderPage('/sales/s1/edit', <EditSalePage />)

    // The REAL page header: back button + title (with a value skeleton for
    // the bill number) + static subtitle.
    expect(screen.getByRole('button', { name: 'Back to Invoice' })).toBeTruthy()
    expect(screen.getByText(/Correct prices, discount, date, or customer/)).toBeTruthy()
    expect(container.querySelector('h1 .skeleton-bar')).toBeTruthy()

    // The real field labels and section titles (static UI).
    for (const label of ['Date', 'Customer', 'Sold Items', 'Updated Totals', 'Additional Discount']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    expect(screen.getByText(/List is read-only — only prices are editable/)).toBeTruthy()

    // Save/Cancel are REAL buttons; Save is unavailable while its
    // prerequisites pend (the row + the financial year).
    const save = screen.getByRole('button', { name: 'Save Changes' })
    expect(save.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()

    // Inputs render disabled with empty values; the customer identity value
    // and the totals values are placeholder slots.
    const dateInput = container.querySelector('input[type="date"]') as HTMLInputElement
    expect(dateInput.disabled).toBe(true)
    expect(container.querySelectorAll('.skeleton-bar').length).toBeGreaterThan(5)

    // The items list holds skeleton rows in the real geometry — the loaded
    // empty state is NOT shown while pending (loading ≠ empty).
    expect(screen.queryByText('No items found for this sale.')).toBeNull()
  })

  it('seeds the form when the row arrives and re-enables editing (the kept init mechanism)', async () => {
    const { default: EditSalePage } = await import('@/pages/sales/EditSalePage')
    const utils = renderPage('/sales/s1/edit', <EditSalePage />)
    expect(screen.getByRole('button', { name: 'Save Changes' }).hasAttribute('disabled')).toBe(true)

    // The row lands — the page's init effect seeds the form.
    saleDetailState.data = SALE_DETAIL
    saleDetailState.isLoading = false
    utils.rerender(
      <QueryClientProvider client={freshClient()}>
        <MemoryRouter initialEntries={['/sales/s1/edit']}>
          <Routes>
            <Route path="/sales" element={<div data-testid="sales-list" />} />
            <Route path="/sales/new" element={<EditSalePage />} />
            <Route path="/sales/:id" element={<div data-testid="sale-detail" />} />
            <Route path="/sales/:id/edit" element={<EditSalePage />} />
            <Route path="/proformas/:id" element={<div data-testid="proforma-detail" />} />
            <Route path="/proformas/:id/edit" element={<EditSalePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    // Seeded values: header identity, date, customer identity, item row.
    expect(screen.getByText('Edit Sale — SAL-2026-27-0001')).toBeTruthy()
    expect(screen.getByDisplayValue('2026-10-07')).toBeTruthy()
    expect(screen.getByText('Priya Verma')).toBeTruthy()
    expect(screen.getByText(/Apple iPhone 13/)).toBeTruthy()

    // The form is live again and Save follows its loaded rule (own year open).
    const dateInput = utils.container.querySelector('input[type="date"]') as HTMLInputElement
    expect(dateInput.disabled).toBe(false)
    expect(screen.getByRole('button', { name: 'Save Changes' }).hasAttribute('disabled')).toBe(false)
  })
})

// ── NewSalePage — payment metadata pending ──────────────────────────────────

describe('NewSalePage — payment metadata pending', () => {
  it('renders the full form immediately; only the account select waits (disabled + Loading…)', async () => {
    const { default: NewSalePage } = await import('@/pages/sales/NewSalePage')
    const { container } = renderPage('/sales/new', <NewSalePage />)

    // The real header + the real form fields from frame 1.
    expect(screen.getByRole('button', { name: 'Back to Sales' })).toBeTruthy()
    expect(screen.getByText('New Sale')).toBeTruthy()
    for (const label of ['Date', 'Customer', 'Sale Items', 'Trade-Ins', 'Payment & Totals', 'Paid Now', 'Deposit Account']) {
      expect(screen.getByText(label)).toBeTruthy()
    }

    // The account/mode-backed select renders disabled with a Loading…
    // placeholder — the form is NOT blocked on it.
    const account = screen.getByRole('button', { name: /Loading…/ })
    expect(account.hasAttribute('disabled')).toBe(true)

    // No bank is selectable yet, so the Payment Mode field is not offered.
    expect(screen.queryByText('Payment Mode')).toBeNull()

    // Date/customer/items are live (not disabled, no placeholders).
    const dateInput = container.querySelector('input[type="date"]') as HTMLInputElement
    expect(dateInput.disabled).toBe(false)
    expect(container.querySelector('.skeleton-bar')).toBeNull()
  })

  it('fills the account select once the payment metadata lands', async () => {
    const { default: NewSalePage } = await import('@/pages/sales/NewSalePage')
    accountsState.banks = {
      data: [{ id: 'bank-1', name: 'Cash', is_cash: true }],
      isLoading: false,
    }
    accountsState.modes = { data: [], isLoading: false }
    renderPage('/sales/new', <NewSalePage />)

    // The real options are offered and the trigger is enabled (the
    // render-phase default selects the first account — Cash).
    expect(screen.queryByRole('button', { name: /Loading…/ })).toBeNull()
    const trigger = screen.getByRole('button', { name: /Cash/ })
    expect(trigger.hasAttribute('disabled')).toBe(false)
  })
})

// ── EditProformaPage — the real editor, read-only until the row lands ───────

describe('EditProformaPage — pending editable view', () => {
  it('renders the real editor read-only (fieldset) with Save unavailable while the representation pends', async () => {
    const { default: EditProformaPage } = await import('@/pages/proformas/EditProformaPage')
    const { container } = renderPage('/proformas/pro-1/edit', <EditProformaPage />)

    // The REAL page header + the real editor's field labels/sections.
    expect(screen.getByRole('button', { name: 'Back to Quotation' })).toBeTruthy()
    // The h1 title value is a static muted "—" (a bill number never shimmers).
    expect(container.querySelector('h1 .skeleton-bar')).toBeNull()
    expect(container.querySelector('h1')?.textContent).toContain('—')
    for (const label of ['Date', 'Customer', 'Quoted Items', 'Trade-In Items', 'Totals']) {
      expect(screen.getByText(label)).toBeTruthy()
    }

    // The whole editor is held read-only while the row resolves, and Save
    // says why (the editor's own amber box).
    expect(document.querySelector('fieldset[disabled]')).toBeTruthy()
    expect(screen.getByText('Loading the quotation…')).toBeTruthy()
  })

  it('re-seeds via the remount key when the EDITABLE view arrives — every recorded line and trade-in survives (the data-loss regression)', async () => {
    const { default: EditProformaPage } = await import('@/pages/proformas/EditProformaPage')
    const utils = renderPage('/proformas/pro-1/edit', <EditProformaPage />)
    expect(document.querySelector('fieldset[disabled]')).toBeTruthy()

    proformaEditState.data = PROFORMA_EDIT_VIEW
    proformaEditState.isLoading = false
    utils.rerender(
      <QueryClientProvider client={freshClient()}>
        <MemoryRouter initialEntries={['/proformas/pro-1/edit']}>
          <Routes>
            <Route path="/proformas/:id" element={<div data-testid="proforma-detail" />} />
            <Route path="/proformas/:id/edit" element={<EditProformaPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    // The seeded values: header identity + the quoted date + the party.
    expect(screen.getByText('Edit Quotation — PRO-2026-27-0001')).toBeTruthy()
    expect(screen.getByDisplayValue('2026-06-15')).toBeTruthy()
    expect(screen.getByDisplayValue('party-1')).toBeTruthy()

    // THE DATA-LOSS REGRESSION: the editor seeds from the EDITABLE
    // representation — BOTH recorded lines (the inventory-backed device
    // AND the legacy free-text line) and the proposed trade-in survive.
    // A page that seeded from the compact detail would render an empty
    // item list and silently clear these on save.
    expect(screen.getByText(/Apple iPhone 15/)).toBeTruthy()
    // The legacy free-text line keeps its recorded description (the editor
    // requires an explicit device mapping before saving — it never drops it).
    expect(screen.getByText(/Screen guard/)).toBeTruthy()
    expect(screen.getByDisplayValue('Old Samsung')).toBeTruthy()

    // The editor is interactive again and Save follows its loaded rule.
    expect(document.querySelector('fieldset[disabled]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save Changes' }).hasAttribute('disabled')).toBe(false)
  })

  it('never fabricates item rows while the editable representation pends (the draft stays unseeded and unactionable)', async () => {
    const { default: EditProformaPage } = await import('@/pages/proformas/EditProformaPage')
    renderPage('/proformas/pro-1/edit', <EditProformaPage />)

    // Gated: read-only fieldset + the loading reason — no fabricated rows.
    // The editor's own empty-geometry note may render inside the DISABLED
    // fieldset (the documented pending contract: inputs render with their
    // empty/pending values), but no line can be added and Save stays
    // unavailable until the editable representation lands and seeds the
    // real recorded lines.
    expect(document.querySelector('fieldset[disabled]')).toBeTruthy()
    expect(screen.getByText('Loading the quotation…')).toBeTruthy()
    expect(screen.queryByText(/Apple iPhone 15/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save Changes' }).hasAttribute('disabled')).toBe(true)
  })
})
