// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SettingsPage — the business configuration hub composition + feature-
 * ownership contract:
 *
 *   - Business profile, Messaging automation, and Payment details are
 *     the three summary cards (the permanent editable Business Profile
 *     form is gone — editing happens through a dialog);
 *   - the Business Profile card summarizes the store row (name, phone,
 *     email, address, GSTIN, website) and opens the edit dialog; the rows
 *     always render (with "—" fallbacks) so the card never
 *     collapses-then-expands; branding (logo + signature) is NOT on the
 *     card — the edit dialog owns the branding uploaders;
 *   - the Business profile + Messaging automation pair is an EXPLICIT
 *     equal-height row (PageGrid align="stretch", h-full cards, flex-grow
 *     rows — surplus shared by the content, never a dead band);
 *   - the Messaging Automation card renders the FIVE switches INLINE (no
 *     dialog) with per-row optimistic save + rollback;
 *   - the Payment Details card summarizes the UPI/QR/enabled state and
 *     opens the manage dialog;
 *   - non-owners see the Edit/Manage actions DISABLED with a lock
 *     explanation (the position is preserved — never hidden by a
 *     capability gap);
 *   - loading is structural (skeletons reserve the final layout); the
 *     static chrome is stable from frame 1.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SettingsPage from '@/pages/settings/SettingsPage'

// ── Mocks ──────────────────────────────────────────────────────────────────

const sessionMock = vi.hoisted(() => ({ isOwner: true }))
const storeMock = vi.hoisted(() => ({
  data: {
    id: 's1',
    name: 'Fusion Gadgets',
    address: '123 Main St',
    phone: '+919876543210',
    email: 'hello@fusiongadgets.in',
    website: 'fusiongadgets.in',
    gstin: '27ABCDE1234F1Z5',
    logo_url: 'https://assets/logo.png',
    signature_url: 'https://assets/sig.png',
  },
  isLoading: false,
}))
const automationMock = vi.hoisted(() => ({
  data: {
    settings: {
      autoSendSale: true,
      autoSendPurchase: false,
      autoSendProforma: true,
      autoSendReceiptIn: false,
      autoSendReceiptOut: false,
    },
  } as unknown,
  isLoading: false,
  isSuccess: true,
}))
const paymentMock = vi.hoisted(() => ({
  data: {
    paymentDetails: {
      enabled: true,
      upiId: 'fusiongadget@upi',
      qrConfigured: true,
      qrPreviewUrl: 'https://assets/qr.png',
      updatedAt: '2026-10-28T10:00:00Z',
    },
  },
  isLoading: false,
}))
const updateMock = vi.hoisted(() => vi.fn())

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => sessionMock,
}))

vi.mock('@/features/settings/api', () => ({
  useStore: () => storeMock,
}))

vi.mock('@/features/messaging/queries', () => ({
  useMessageSettings: () => automationMock,
  useUpdateMessageSettings: () => ({ mutate: updateMock, isPending: false }),
  usePaymentDetails: () => paymentMock,
  messagingKeys: { paymentDetails: ['messaging', 'payment-details'], overview: ['messaging', 'overview'] },
}))

vi.mock('@/features/settings/BusinessProfileEditDialog', () => ({
  BusinessProfileEditDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="biz-dialog" /> : null,
}))

vi.mock('@/features/settings/AutomationManageDialog', () => ({
  AUTO_SEND_FIELDS: [
    { key: 'autoSendSale', label: 'Sales Invoice', description: 'd1' },
    { key: 'autoSendPurchase', label: 'Purchase Bill', description: 'd2' },
    { key: 'autoSendProforma', label: 'Quotation / Proforma', description: 'd3' },
    { key: 'autoSendReceiptIn', label: 'Payment Receipt (In)', description: 'd4' },
    { key: 'autoSendReceiptOut', label: 'Payment Receipt (Out)', description: 'd5' },
  ],
  useAutomationSettings: () => ({
    settings: (automationMock.data as { settings: Record<string, boolean> } | null)?.settings ?? {
      autoSendSale: false,
      autoSendPurchase: false,
      autoSendProforma: false,
      autoSendReceiptIn: false,
      autoSendReceiptOut: false,
    },
    pending: automationMock.isLoading,
    saving: new Set<string>(),
    toggle: updateMock,
    isOwner: sessionMock.isOwner,
  }),
  useAutomationSummary: () => ({
    enabled: ['Sales Invoice', 'Quotation / Proforma'],
    disabled: ['Purchase Bill', 'Payment Receipt (In)', 'Payment Receipt (Out)'],
  }),
}))

vi.mock('@/features/settings/PaymentDetailsManageDialog', () => ({
  PaymentDetailsManageDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="payment-dialog" /> : null,
  usePaymentDetailsSummary: () => paymentMock.data.paymentDetails,
}))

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
  sessionMock.isOwner = true
  // Reset the automation mock state (the pending test mutates it).
  automationMock.isLoading = false
  automationMock.data = {
    settings: {
      autoSendSale: true,
      autoSendPurchase: false,
      autoSendProforma: true,
      autoSendReceiptIn: false,
      autoSendReceiptOut: false,
    },
  }
})

describe('SettingsPage — composition + feature ownership', () => {
  it('renders the three summary cards: Business profile, Messaging automation, Payment details', () => {
    renderPage()
    expect(screen.getByText('Business profile')).toBeTruthy()
    expect(screen.getByText('Messaging automation')).toBeTruthy()
    expect(screen.getByText('Payment details')).toBeTruthy()
  })

  it('the Business profile + Messaging automation pair is an EQUAL-HEIGHT row (explicit align=stretch)', () => {
    renderPage()
    const profileCard = screen.getByText('Business profile').closest('section')
    const automationCard = screen.getByText('Messaging automation').closest('section')
    expect(profileCard).toBeTruthy()
    expect(automationCard).toBeTruthy()
    // Both cards FILL their column — the tallest sibling defines the row.
    expect(profileCard?.className).toContain('h-full')
    expect(automationCard?.className).toContain('h-full')
    const profileCol = profileCard?.parentElement
    const automationCol = automationCard?.parentElement
    expect(profileCol?.className).toContain('lg:col-span-7')
    expect(automationCol?.className).toContain('lg:col-span-5')
    // Both columns are cells of the SAME grid row, and that row carries
    // the explicit equal-height opt-in (lg:items-stretch) ON TOP of the
    // mobile default (items-start) — the stretch must never leak below lg.
    expect(profileCol?.parentElement).toBe(automationCol?.parentElement)
    const grid = profileCol?.parentElement
    expect(grid?.className).toContain('lg:grid-cols-12')
    expect(grid?.className).toContain('lg:items-stretch')
    expect(grid?.className).toContain('items-start')
  })

  it('Business profile summarizes the store row (name, phone, email, address, GSTIN, website)', () => {
    renderPage()
    expect(screen.getByText('Fusion Gadgets')).toBeTruthy()
    expect(screen.getByText('+919876543210')).toBeTruthy()
    expect(screen.getByText('hello@fusiongadgets.in')).toBeTruthy()
    expect(screen.getByText('123 Main St')).toBeTruthy()
    expect(screen.getByText('27ABCDE1234F1Z5')).toBeTruthy()
    expect(screen.getByText('fusiongadgets.in')).toBeTruthy()
  })

  it('Business profile does NOT render branding thumbnails (the edit dialog owns them)', () => {
    renderPage()
    // No Branding section label.
    expect(screen.queryByText('Branding')).toBeNull()
    // No thumbnail placeholders/captions and no logo/signature images.
    expect(screen.queryByText('No logo')).toBeNull()
    expect(screen.queryByText('No signature')).toBeNull()
    expect(screen.queryByAltText('Logo')).toBeNull()
    expect(screen.queryByAltText('Signature')).toBeNull()
  })

  it('Edit opens the BusinessProfileEditDialog', () => {
    renderPage()
    expect(screen.queryByTestId('biz-dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
    expect(screen.getByTestId('biz-dialog')).toBeTruthy()
  })

  it('Messaging automation renders the FIVE inline switches (no dialog, no badges, no row descriptions)', () => {
    renderPage()
    // The five switches render as real role=switch controls.
    const switches = screen.getAllByRole('switch')
    expect(switches).toHaveLength(5)
    // The five labels render as real text.
    for (const label of [
      'Sales Invoice',
      'Purchase Bill',
      'Quotation / Proforma',
      'Payment Receipt (In)',
      'Payment Receipt (Out)',
    ]) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    // The rows carry NO descriptions (removed — the labels are
    // self-explanatory and the card stays dense).
    expect(screen.queryByText(/Automatically send the invoice/i)).toBeNull()
    expect(screen.queryByText(/Automatically send the bill/i)).toBeNull()
    expect(screen.queryByText(/initial payment made during/i)).toBeNull()
    // The "saves automatically" footer note is present.
    expect(screen.getByText(/Changes save automatically/i)).toBeTruthy()
    // No Enabled/Disabled badges as switch substitutes.
    expect(screen.queryByText('Enabled')).toBeNull()
    expect(screen.queryByText('Disabled')).toBeNull()
  })

  it('Payment details is a thin strip: the three facts render inline on one row', () => {
    renderPage()
    // The strip shows all three facts.
    expect(screen.getByText('UPI ID')).toBeTruthy()
    expect(screen.getByText('QR code')).toBeTruthy()
    expect(screen.getByText('Pay now')).toBeTruthy()
    // The fact values.
    expect(screen.getByText('fusiongadget@upi')).toBeTruthy()
    expect(screen.getByText('Configured')).toBeTruthy()
    expect(screen.getByText('On')).toBeTruthy()
  })

  it('Manage (payment details) opens the PaymentDetailsManageDialog', () => {
    renderPage()
    expect(screen.queryByTestId('payment-dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Manage$/ }))
    expect(screen.getByTestId('payment-dialog')).toBeTruthy()
  })
})

describe('SettingsPage — loading stability (no collapse-then-expand)', () => {
  it('Messaging automation renders the five switches (disabled, off) while the read pends', () => {
    automationMock.isLoading = true
    automationMock.data = null
    renderPage()
    const switches = screen.getAllByRole('switch') as HTMLButtonElement[]
    expect(switches).toHaveLength(5)
    for (const sw of switches) {
      expect(sw.disabled).toBe(true)
      expect(sw.getAttribute('aria-checked')).toBe('false')
    }
    // No skeleton bars in the automation card (the switches are real
    // disabled controls, per the skeleton contract).
    expect(document.querySelectorAll('.skeleton-bar').length).toBe(0)
  })

  it('toggling an automation switch persists through the mutation', () => {
    renderPage()
    fireEvent.click(screen.getByRole('switch', { name: 'Purchase Bill' }))
    expect(updateMock).toHaveBeenCalledWith(
      'autoSendPurchase',
      true,
    )
  })
})

describe('SettingsPage — capability states (actions stay visible + disabled)', () => {
  it('non-owners see the Edit action disabled with a lock (not hidden)', () => {
    sessionMock.isOwner = false
    renderPage()
    const editBtn = screen.getByRole('button', { name: /Edit — only the owner can change store details/i }) as HTMLButtonElement
    expect(editBtn.disabled).toBe(true)
  })

  it('non-owners see the Manage (payment) action disabled with a lock (not hidden)', () => {
    sessionMock.isOwner = false
    renderPage()
    const manageBtn = screen.getByRole('button', { name: /Manage — only the owner can change payment details/i }) as HTMLButtonElement
    expect(manageBtn.disabled).toBe(true)
  })

  it('non-owners see the automation switches disabled + a read-only notice', () => {
    sessionMock.isOwner = false
    renderPage()
    expect(screen.getByText(/Read-only — only the owner can change message settings/i)).toBeTruthy()
    const switches = screen.getAllByRole('switch') as HTMLButtonElement[]
    for (const sw of switches) {
      expect(sw.disabled).toBe(true)
    }
  })
})
