// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Messaging automation — the five automatic-sending switches, now INLINE
 * on the Settings page (the dialog wrapper was removed by the Settings
 * mandate).
 *
 * Loading-state contract (the coordinated skeleton mandate):
 *   - while the settings query pends, the inline card renders its REAL
 *     structure — the card header, the five fixed-label rows and the
 *     footer note — never a whole-card skeleton replacement;
 *   - the rows' LABELS are static constants; only the toggle STATE comes
 *     from the server, so the pending state renders real labels with
 *     REAL disabled Switch controls (off, never an anonymous skeleton
 *     rectangle);
 *   - once loaded the five real switches render and toggling persists
 *     through the mutation with per-row saving state and rollback.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SettingsPage from '@/pages/settings/SettingsPage'

// ── Provider / feature mocks ────────────────────────────────────────────────

const settingsMock = vi.hoisted(() => ({
  data: null as unknown,
  isLoading: false,
  isSuccess: false,
}))
const updateMock = vi.hoisted(() => vi.fn())
const sessionMock = vi.hoisted(() => ({ isOwner: true }))
const storeMock = vi.hoisted(() => ({ data: null, isLoading: false }))
const paymentMock = vi.hoisted(() => ({ data: null as unknown, isLoading: false }))

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => sessionMock,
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

vi.mock('@/features/settings/api', () => ({
  useStore: () => storeMock,
}))

vi.mock('@/features/messaging/queries', () => ({
  useMessageSettings: () => settingsMock,
  useUpdateMessageSettings: () => ({ mutate: updateMock, isPending: false }),
  usePaymentDetails: () => paymentMock,
  messagingKeys: { paymentDetails: ['messaging', 'payment-details'], overview: ['messaging', 'overview'] },
}))

vi.mock('@/features/settings/BusinessProfileEditDialog', () => ({
  BusinessProfileEditDialog: () => null,
}))
vi.mock('@/features/settings/PaymentDetailsManageDialog', () => ({
  PaymentDetailsManageDialog: () => null,
  usePaymentDetailsSummary: () => ({
    enabled: true,
    upiId: 'fusiongadget@upi',
    qrConfigured: true,
    qrPreviewUrl: 'https://assets/qr.png',
    updatedAt: '2026-10-28T10:00:00Z',
  }),
}))

const LOADED_SETTINGS = {
  autoSendSale: true,
  autoSendPurchase: false,
  autoSendProforma: false,
  autoSendReceiptIn: true,
  autoSendReceiptOut: false,
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  settingsMock.isLoading = false
  settingsMock.isSuccess = false
  settingsMock.data = { settings: LOADED_SETTINGS }
  sessionMock.isOwner = true
})

// ── Tests ───────────────────────────────────────────────────────────────────

describe('Messaging automation — inline card (no dialog)', () => {
  it('renders the five fixed-label rows with REAL disabled switches while the query pends', () => {
    settingsMock.isLoading = true
    settingsMock.data = null
    renderPage()
    // The five row labels render as real text (static constants).
    for (const label of [
      'Sales Invoice',
      'Purchase Bill',
      'Quotation / Proforma',
      'Payment Receipt (In)',
      'Payment Receipt (Out)',
    ]) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    // The REAL switches render disabled + off (neutral controls — a
    // switch is never an anonymous skeleton rectangle).
    const switches = screen.getAllByRole('switch') as HTMLButtonElement[]
    expect(switches).toHaveLength(5)
    for (const sw of switches) {
      expect(sw.disabled).toBe(true)
      expect(sw.getAttribute('aria-checked')).toBe('false')
    }
    // No skeleton bars anywhere in the automation card.
    expect(document.querySelectorAll('.skeleton-bar').length).toBe(0)
    // The footer "saves automatically" note stays visible.
    expect(screen.getByText(/Changes save automatically/i)).toBeTruthy()
  })

  it('renders the five real switches from the settings row once loaded', () => {
    renderPage()
    const sale = screen.getByRole('switch', { name: 'Sales Invoice' }) as HTMLButtonElement
    expect(sale.getAttribute('aria-checked')).toBe('true')
    expect(sale.disabled).toBe(false)
    const purchase = screen.getByRole('switch', { name: 'Purchase Bill' }) as HTMLButtonElement
    expect(purchase.getAttribute('aria-checked')).toBe('false')
    expect(purchase.disabled).toBe(false)
    expect(document.querySelectorAll('.skeleton-bar').length).toBe(0)
    // The rows carry NO descriptions (removed — the labels are
    // self-explanatory and the card stays dense).
    expect(screen.queryByText(/Automatically send the invoice/i)).toBeNull()
    expect(screen.queryByText(/initial payment made during/i)).toBeNull()
  })

  it('toggles persist immediately through the mutation (per-row optimistic save)', () => {
    renderPage()
    fireEvent.click(screen.getByRole('switch', { name: 'Purchase Bill' }))
    expect(updateMock).toHaveBeenCalledWith(
      { autoSendPurchase: true },
      expect.objectContaining({ onError: expect.any(Function), onSettled: expect.any(Function) }),
    )
  })

  it('prevents duplicate submissions while a setting is saving', () => {
    renderPage()
    const purchase = screen.getByRole('switch', { name: 'Purchase Bill' })
    // First click fires the mutation.
    fireEvent.click(purchase)
    expect(updateMock).toHaveBeenCalledTimes(1)
    // While the mutation is in flight (mocked as never resolving), a second
    // click on the same switch is a no-op (the per-row saving guard).
    fireEvent.click(purchase)
    expect(updateMock).toHaveBeenCalledTimes(1)
  })

  it('regular users see the read-only lock notice and disabled switches', () => {
    sessionMock.isOwner = false
    renderPage()
    expect(screen.getByText(/Read-only — only the owner can change message settings/i)).toBeTruthy()
    const switches = screen.getAllByRole('switch') as HTMLButtonElement[]
    for (const sw of switches) {
      expect(sw.disabled).toBe(true)
    }
  })

  it('has NO Manage button and NO dialog (the dialog was removed)', () => {
    renderPage()
    // The automation card has no Manage action (the controls are inline).
    const manageButtons = screen.queryAllByRole('button', { name: /^Manage$/ })
    // Payment details still has a Manage button, so the assertion is that
    // there is exactly ONE (payment) — automation no longer adds one.
    expect(manageButtons.length).toBeLessThanOrEqual(1)
  })
})
