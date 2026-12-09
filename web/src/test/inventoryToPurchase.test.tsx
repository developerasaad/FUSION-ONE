// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Inventory-to-Purchase integration (migration 0020) — frontend coverage.
 *
 *   1. createPurchase payload mapping — existing-device lines (Type A) and
 *      new-device lines (Type B) are represented explicitly in the API
 *      payload (never inferred from an IMEI lookup).
 *   2. NewPurchasePage — a preselected existing device (?item=<id>) seeds
 *      an existing-device line: identity read-only from the record, the
 *      recorded cost shown as reference (not as a confirmed supplier cost),
 *      the confirmed bill cost editable, lines removable without any
 *      inventory write, mixed bills submitting both line types, and a
 *      stale/uneligible preselection rejected with a clear message.
 *   3. ExistingDevicePickerModal — the in-form picker lists eligible
 *      devices (in stock AND sold), hides already-selected ones, and
 *      appends a line on selection.
 *   4. InventoryPage — the "Add to Purchase" row action appears only for
 *      eligible devices in an open year and navigates to the purchase
 *      form carrying the device id.
 *
 * Follows the established test conventions: feature-module mocks
 * (vi.mock of the data layer), a fresh QueryClient per render, and
 * MemoryRouter for routing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// ── Shared fixtures ──────────────────────────────────────────────────────────

const FY = { id: 'fy-1', start_date: '2027-04-01', end_date: '2028-03-31', status: 'open' as const }

const ELIGIBLE = [
  { id: 'dev-1', brand: 'Samsung', model: 'Galaxy S23', imei: '111111111111111', ram_rom: '8/256', color: 'Black', purchase_price: 20000, base_selling_price: 26000, status: 'sold' as const },
  { id: 'dev-2', brand: 'Poco', model: 'X6 5G', imei: '222222222222222', ram_rom: '8/128', color: 'Blue', purchase_price: 9000, base_selling_price: 12000, status: 'in_stock' as const },
]

const apiFetchMock = vi.hoisted(() => vi.fn())
const createPurchaseMock = vi.hoisted(() => vi.fn())
const eligibleState = vi.hoisted(() => ({ data: null as unknown, isLoading: false }))
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), toast: vi.fn(), remove: vi.fn() }))
const invalidateMock = vi.hoisted(() => ({
  invalidatePurchases: vi.fn().mockResolvedValue(undefined),
  invalidateInventory: vi.fn().mockResolvedValue(undefined),
  invalidateParties: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/platform/api/client', () => ({
  apiFetch: apiFetchMock,
}))

vi.mock('@/features/purchases/mutations', () => ({
  createPurchase: (...args: unknown[]) => createPurchaseMock(...(args as [])),
}))

vi.mock('@/features/purchases/api', () => ({
  usePurchaseEligibleItems: () => eligibleState,
}))

vi.mock('@/features/accounts/api', () => ({
  useBankAccounts: () => ({ data: [{ id: 'bank-1', name: 'Cash', is_cash: true }], isLoading: false }),
  usePaymentModes: () => ({ data: [], isLoading: false }),
}))

vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => toastMock,
}))

vi.mock('@/features/invalidate', () => invalidateMock)

vi.mock('@/components/parties/PartyFormModal', () => ({
  PartyFormModal: () => null,
}))

vi.mock('@/components/parties/PartyCombobox', () => ({
  PartyCombobox: ({ onChange }: { onChange: (id: string) => void }) => (
    <button type="button" onClick={() => onChange('party-1')}>Pick Supplier</button>
  ),
}))

beforeEach(() => {
  apiFetchMock.mockReset()
  createPurchaseMock.mockReset()
  toastMock.success.mockReset()
  toastMock.error.mockReset()
  eligibleState.data = ELIGIBLE
  eligibleState.isLoading = false
})

function freshQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
}

/** Probe route — records navigation targets. */
let lastLocation = ''
function LocationProbe() {
  const location = useLocation()
  lastLocation = `${location.pathname}${location.search}`
  return <div data-testid="location-probe" />
}

// ── 1. createPurchase payload mapping ───────────────────────────────────────

describe('createPurchase — mixed existing/new line payload', () => {
  it('maps existing-device lines to explicit inventory_item_id references and new-device lines to full details', async () => {
    apiFetchMock.mockResolvedValue({ purchase_id: 'pur-1', bill_number: 'PUR-2027-28-0001' })

    // The REAL mutation module (the page-level mock stays in place for the
    // rendering suites below).
    const actual = await vi.importActual<typeof import('@/features/purchases/mutations')>('@/features/purchases/mutations')
    await actual.createPurchase({
      partyId: 'party-1',
      date: '2027-05-01',
      items: [
        { inventory_item_id: 'dev-1', brand: 'Samsung', model: 'Galaxy S23', imei: '111111111111111', ram_rom: '8/256', color: 'Black', purchase_price: '19500', base_selling_price: '26000' },
        { brand: 'Apple', model: 'iPhone 15', imei: '123456789012345', ram_rom: '8/128', color: 'Blue', purchase_price: '50000', base_selling_price: '55000' },
      ],
      total: 69500,
      paid: 0,
      due: 69500,
      bankAccountId: 'bank-1',
      paymentModeId: '',
      financialYear: FY,
    })

    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock.mock.calls[0][0]).toBe('/api/purchases')
    expect(apiFetchMock.mock.calls[0][1].method).toBe('POST')
    const payload = apiFetchMock.mock.calls[0][1].body
    expect(payload.party_id).toBe('party-1')
    expect(payload.financial_year_id).toBe('fy-1')
    // The server computes the money — the payload never carries total/due.
    expect('total' in payload).toBe(false)
    expect('due' in payload).toBe(false)
    expect(payload.items).toHaveLength(2)
    // Type A — explicit reference + confirmed cost; identity is NOT sent.
    expect(payload.items[0]).toEqual({ inventory_item_id: 'dev-1', purchase_price: 19500 })
    // Type B — the original full new-device shape.
    expect(payload.items[1]).toEqual({
      brand: 'Apple', model: 'iPhone 15', imei: '123456789012345',
      ram_rom: '8/128', color: 'Blue', purchase_price: 50000, base_selling_price: 55000,
    })
  })
})

// ── 2. NewPurchasePage — existing-device lines ──────────────────────────────

async function renderNewPurchase(initialEntry = '/purchases/new?item=dev-1') {
  const { default: NewPurchasePage } = await import('@/pages/purchases/NewPurchasePage')
  const qc = freshQueryClient()
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <Routes>
          <Route path="/purchases/new" element={<NewPurchasePage />} />
          <Route path="/purchases/:id" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function fillNewDeviceLine(index: number) {
  // Fill the (index+1)-th line block's new-device fields.
  const imeiInputs = screen.getAllByPlaceholderText('123456789012345')
  fireEvent.change(imeiInputs[index], { target: { value: '123456789012345' } })
  fireEvent.change(screen.getAllByPlaceholderText('Apple')[index], { target: { value: 'Apple' } })
  fireEvent.change(screen.getAllByPlaceholderText('iPhone 15')[index], { target: { value: 'iPhone 15' } })
  fireEvent.change(screen.getAllByPlaceholderText('12/256')[index], { target: { value: '8/128' } })
  fireEvent.change(screen.getAllByPlaceholderText('Black')[index], { target: { value: 'Blue' } })
  const money = screen.getAllByPlaceholderText('0.00')
  // The existing line's cost input + the new line's two money inputs.
  fireEvent.change(money[1 + index * 2], { target: { value: '50000' } })
  fireEvent.change(money[2 + index * 2], { target: { value: '55000' } })
}

describe('NewPurchasePage — preselected existing device', () => {
  it('seeds the device as an existing-device line with read-only identity and a recorded-cost reference', async () => {
    await renderNewPurchase()

    // The badge distinguishes the line and its inventory status.
    expect(await screen.findByText('Existing · Sold')).toBeTruthy()

    // Identity comes from the record — the inputs are read-only.
    const imeiInput = screen.getByDisplayValue('111111111111111') as HTMLInputElement
    expect(imeiInput.disabled).toBe(true)
    expect((screen.getByDisplayValue('Samsung') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByDisplayValue('Galaxy S23') as HTMLInputElement).disabled).toBe(true)

    // The recorded cost is shown as REFERENCE, explicitly not a confirmed
    // supplier cost, and the cost field is prefilled with it (editable).
    expect(screen.getByText(/Recorded inventory cost/i)).toBeTruthy()
    expect(screen.getByText(/not yet billed/i)).toBeTruthy()
    const costInputs = screen.getAllByPlaceholderText('0.00')
    expect((costInputs[0] as HTMLInputElement).value).toBe('20000')
    expect((costInputs[0] as HTMLInputElement).disabled).toBeFalsy()
  })

  it('removes a preselected line without any inventory write', async () => {
    await renderNewPurchase('/purchases/new?item=dev-1&item=dev-2')
    expect(await screen.findByText('Existing · Sold')).toBeTruthy()
    expect(screen.getByText('Existing · In Stock')).toBeTruthy()

    // Add one more line so Remove is offered, then remove BOTH existing
    // lines — nothing may hit the database (the mutation layer is mocked;
    // the page only mutates on Save).
    fireEvent.click(screen.getByText('Add Another Phone'))
    const removeButtons = screen.getAllByRole('button', { name: /^Remove phone/i })
    expect(removeButtons.length).toBe(3)
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove phone 1$/i })[0])
    expect(screen.queryByText('Existing · Sold')).toBeNull()
    expect(createPurchaseMock).not.toHaveBeenCalled()
    expect(apiFetchMock).not.toHaveBeenCalled()
  })

  it('submits a mixed bill: the existing device reference plus a genuinely new device', async () => {
    createPurchaseMock.mockResolvedValue({ purchaseId: 'pur-9', billNumber: 'PUR-2027-28-0009' })
    await renderNewPurchase('/purchases/new?item=dev-1')
    expect(await screen.findByText('Existing · Sold')).toBeTruthy()

    // Confirm the existing device's bill cost.
    fireEvent.change(screen.getAllByPlaceholderText('0.00')[0], { target: { value: '19500' } })

    // Supplier + one new-device line.
    fireEvent.click(screen.getByText('Pick Supplier'))
    fireEvent.click(screen.getByText('Add Another Phone'))
    await fillNewDeviceLine(0)

    fireEvent.click(screen.getByText('Save Purchase'))

    await waitFor(() => expect(createPurchaseMock).toHaveBeenCalledTimes(1))
    const items = createPurchaseMock.mock.calls[0][0].items
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ inventory_item_id: 'dev-1', purchase_price: '19500' })
    expect(items[1]).toMatchObject({ brand: 'Apple', imei: '123456789012345', purchase_price: '50000' })
    // The existing invalidation conventions refresh the affected surfaces —
    // prefix keys under the server-paginated architecture (no fy scoping).
    await waitFor(() => expect(invalidateMock.invalidatePurchases).toHaveBeenCalledWith())
    expect(invalidateMock.invalidateInventory).toHaveBeenCalledWith()
    // Success navigates to the saved bill.
    await waitFor(() => expect(lastLocation).toBe('/purchases/pur-9'))
    expect(toastMock.success).toHaveBeenCalled()
  })

  it('blocks the submit when an existing-device line has no confirmed cost', async () => {
    await renderNewPurchase()
    expect(await screen.findByText('Existing · Sold')).toBeTruthy()
    fireEvent.click(screen.getByText('Pick Supplier'))

    // Empty the confirmed cost (back to the untouched state → invalid).
    fireEvent.change(screen.getAllByPlaceholderText('0.00')[0], { target: { value: '' } })
    fireEvent.click(screen.getByText('Save Purchase'))

    expect(createPurchaseMock).not.toHaveBeenCalled()
    // The inline error appears on the line's cost field.
    await waitFor(() => expect(screen.getAllByText('Enter a valid purchase price.').length).toBeGreaterThan(0))
  })

  it('rejects a preselection that is no longer eligible, with a clear message', async () => {
    eligibleState.data = [] // nothing eligible anymore (e.g. acquisition recorded meanwhile)
    await renderNewPurchase('/purchases/new?item=dev-1')

    await waitFor(() => expect(toastMock.error).toHaveBeenCalled())
    expect(toastMock.error.mock.calls[0][0]).toBe('Device Unavailable')
    expect(screen.queryByText('Existing · Sold')).toBeNull()
    // The form still opens normally with a fresh new-device line.
    expect(await screen.findByPlaceholderText('123456789012345')).toBeTruthy()
  })

  it('flags a new-device line typed with the existing device IMEI as a duplicate', async () => {
    await renderNewPurchase('/purchases/new?item=dev-1')
    expect(await screen.findByText('Existing · Sold')).toBeTruthy()
    fireEvent.click(screen.getByText('Pick Supplier'))
    fireEvent.click(screen.getByText('Add Another Phone'))
    // Type the existing device's IMEI into the new line.
    fireEvent.change(screen.getAllByPlaceholderText('123456789012345')[0], { target: { value: '111111111111111' } })
    fireEvent.blur(screen.getAllByPlaceholderText('123456789012345')[0])
    fireEvent.click(screen.getByText('Save Purchase'))
    expect(await screen.findAllByText('This IMEI is already in the list.')).not.toHaveLength(0)
    expect(createPurchaseMock).not.toHaveBeenCalled()
  })
})

// ── 3. ExistingDevicePickerModal ────────────────────────────────────────────

describe('ExistingDevicePickerModal', () => {
  it('lists eligible devices (in stock AND sold), hides excluded ones, and selects on click', async () => {
    const onSelect = vi.fn()
    const { ExistingDevicePickerModal } = await import('@/components/purchases/ExistingDevicePickerModal')
    render(
      <MemoryRouter>
        <ExistingDevicePickerModal
          isOpen
          onClose={vi.fn()}
          devices={ELIGIBLE}
          excludeIds={['dev-2']}
          onSelect={onSelect}
        />
      </MemoryRouter>,
    )

    // The excluded (already on the bill) device is hidden; the other shows.
    expect(screen.queryByText('222222222222222')).toBeNull()
    expect(screen.getByText('111111111111111')).toBeTruthy()
    expect(screen.getByText('Sold')).toBeTruthy()
    expect(screen.getByText(/not yet recorded on any supplier bill/i)).toBeTruthy()

    fireEvent.click(screen.getByText('111111111111111'))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0][0]).toMatchObject({ id: 'dev-1', status: 'sold' })
  })
})

// ── 4. InventoryPage — the Add to Purchase row action ───────────────────────

const inventoryState = vi.hoisted(() => ({
  data: [
    { id: 'dev-1', brand: 'Samsung', model: 'Galaxy S23', imei: '111111111111111', ram_rom: '8/256', color: 'Black', purchase_price: 20000, base_selling_price: 26000, status: 'sold' },
    { id: 'dev-9', brand: 'Vivo', model: 'V25', imei: '999999999999999', ram_rom: '8/128', color: 'White', purchase_price: 3000, base_selling_price: 4000, status: 'in_stock' },
  ],
  isLoading: false,
}))

vi.mock('@/features/inventory/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/inventory/api')>()),
  // The server-paginated browse contract: the page flattens query.data.pages.
  useInventoryPage: () => ({
    data: {
      pages: [{ items: inventoryState.data, page: { next_cursor: null, has_more: false }, filter: null }],
      pageParams: [''],
    },
    isLoading: inventoryState.isLoading,
    isError: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}))

vi.mock('@/features/inventory/search', () => ({
  useInventorySearch: () => ({ rows: [], isSearching: false, isSuccess: true, isError: false }),
}))

describe('InventoryPage — Add to Purchase row action', () => {
  it('shows the action only for eligible devices in an open year and navigates carrying the device id', async () => {
    const user = userEvent.setup()
    const { default: InventoryPage } = await import('@/pages/inventory/InventoryPage')
    const qc = freshQueryClient()
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/inventory']}>
          <LocationProbe />
          <Routes>
            <Route path="/inventory" element={<InventoryPage />} />
            <Route path="/purchases/new" element={<LocationProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    // dev-1 is eligible (sold manual device) → the action renders (the
    // table renders desktop + mobile action layouts — findAll matches both).
    const actions = await screen.findAllByRole('button', { name: 'Add Samsung Galaxy S23 to a purchase' })
    expect(actions.length).toBeGreaterThan(0)
    // dev-9 is NOT in the eligible set → no action for it.
    expect(screen.queryByRole('button', { name: 'Add Vivo V25 to a purchase' })).toBeNull()

    await user.click(actions[0])
    await waitFor(() => expect(lastLocation).toBe('/purchases/new?item=dev-1'))
  })
})
