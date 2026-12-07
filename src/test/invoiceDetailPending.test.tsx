// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Invoice detail pages — the PENDING (unresolved invoice row) contract.
 *
 * The core loading rule: THE SMALLEST COMPONENT ACTUALLY WAITING FOR DATA
 * OWNS THE LOADING STATE. The detail pages therefore render the REAL
 * InvoiceViewLayout immediately — the real PageHeader (with its back
 * button), the real InvoiceSidebar (section labels, button shells, WhatsApp
 * action) and the real document area (the viewer's own neutral A4 sheet) —
 * and the genuinely unresolved VALUES render as STATIC muted "—"
 * placeholders (never animated bars — a bill number, a name and a date do
 * not shimmer):
 *
 *   - header: title (bill number) renders a static "—" and the status badge
 *     is simply absent while pending; the static subtitle part ("Tax
 *     invoice" / "Purchase bill" / "Quotation") renders immediately and the
 *     party name simply completes it;
 *   - sidebar metadata: the Customer / Date VALUES are static "—" (the block
 *     carries aria-busy for assistive tech);
 *   - actions that need the invoice row are REAL buttons, DISABLED (Save
 *     PDF · Share · Print · Receive Payment / Pay Party · Payments · the
 *     proforma lifecycle actions);
 *   - actions that need only the route id stay available immediately
 *     (Send via WhatsApp — a durable server-side intent — and Payment
 *     Reminders).
 *
 * These tests pin that contract for all three detail pages while their
 * detail query is pending.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// ── Mocks ────────────────────────────────────────────────────────────────────

const fy = { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open' }

// The three detail queries: PENDING (no data yet, not errored).
const saleDetailMock = vi.hoisted(() => ({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() }))
const purchaseDetailMock = vi.hoisted(() => ({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() }))
const proformaDetailMock = vi.hoisted(() => ({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() }))

vi.mock('@/features/sales/api', () => ({
  useSaleDetail: () => saleDetailMock,
  salesKeys: { detail: (id: string) => ['sale-detail', id] },
}))
vi.mock('@/features/sales/mutations', () => ({
  cancelSale: vi.fn(),
  deleteSale: vi.fn(),
  createTradeInPurchaseBill: vi.fn(),
}))
vi.mock('@/features/purchases/api', () => ({
  usePurchaseDetail: () => purchaseDetailMock,
}))
vi.mock('@/features/proformas/api', () => ({
  useProformaDetail: () => proformaDetailMock,
}))
vi.mock('@/features/proformas/mutations', () => ({
  voidProforma: vi.fn(),
}))

// The document layer: the viewer starts with no artifact (its own neutral
// A4 sheet covers the document area); every document action reports idle.
vi.mock('@/features/invoice/useInvoicePdf', () => ({
  useInvoicePdf: () => ({ blob: null, status: 'loading', error: null, isRefreshing: false, refresh: vi.fn() }),
}))
vi.mock('@/features/invoice/useInvoiceDocumentActions', () => ({
  useInvoiceDocumentActions: () => ({
    save: vi.fn(),
    share: vi.fn(),
    print: vi.fn(),
    canShare: () => false,
    isSaving: false,
    isSharing: false,
    isPrinting: false,
  }),
}))

vi.mock('@/components/providers/FinancialYearProvider', () => ({
  useFinancialYear: () => ({
    financialYears: [fy],
    selectedYear: fy,
    openYear: fy,
    isReadOnly: false,
    isLoading: false,
  }),
}))
vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ toast: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), remove: vi.fn() }),
}))

// The WhatsApp send action stays REAL (it needs only the route id); only its
// behavior layer is stubbed so no message pipeline starts.
vi.mock('@/features/messaging/useManualMessageSend', () => ({
  useManualMessageSend: () => ({ send: vi.fn() }),
}))
vi.mock('@/platform/messaging/http', () => ({
  sendSaleInvoice: vi.fn(),
  sendPurchaseInvoice: vi.fn(),
  sendProformaInvoice: vi.fn(),
}))

// Dialogs render nothing while closed/pending — not the page's concern here.
vi.mock('@/components/payments/PaymentDialog', () => ({ PaymentDialog: () => null }))
vi.mock('@/components/payments/PaymentsDialog', () => ({ PaymentsDialog: () => null }))
vi.mock('@/components/invoice/ReminderDialog', () => ({ ReminderDialog: () => null }))
vi.mock('@/components/proformas/ConvertProformaDialog', () => ({ ConvertProformaDialog: () => null }))

// The origin-proforma lookup is disabled without a sale row; keep the API
// client inert regardless.
vi.mock('@/platform/api/client', () => ({ apiFetch: vi.fn() }))

import SaleDetailPage from '@/pages/sales/SaleDetailPage'
import PurchaseDetailPage from '@/pages/purchases/PurchaseDetailPage'
import ProformaDetailPage from '@/pages/proformas/ProformaDetailPage'

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

/** Render a detail page at its real route so useParams resolves the id. */
function renderAt(element: React.ReactElement, routePattern: string, initialEntry: string) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path={routePattern} element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks()
  saleDetailMock.data = undefined
  purchaseDetailMock.data = undefined
  proformaDetailMock.data = undefined
})

// ── Sale detail ──────────────────────────────────────────────────────────────

describe('SaleDetailPage — while the sale row is unresolved', () => {
  it('renders the real page chrome: PageHeader back button, section labels, neutral document area', () => {
    renderAt(<SaleDetailPage />, '/sales/:id', '/sales/sale-1')

    // The REAL PageHeader back button (not a placeholder bar) — immediately
    // actionable.
    expect(button('Back to Sales').disabled).toBe(false)

    // The sidebar's real section labels render immediately. Both 'Invoice'
    // labels render while pending: the metadata section AND the (open-year)
    // Invoice module section — the real structure, not a hand-drawn variant.
    expect(screen.getAllByText('Invoice')).toHaveLength(2)
    expect(screen.getByText('Export')).toBeTruthy()
    expect(screen.getByText('WhatsApp')).toBeTruthy()
    expect(screen.getByText('Payment')).toBeTruthy()

    // The document area renders its final container immediately — the
    // viewer's own neutral A4 sheet (it owns the artifact's loading state).
    expect(document.querySelector('[style*="aspect-ratio"]')).not.toBeNull()
  })

  it('renders the real action buttons: data-dependent ones present and disabled, route-id ones available', () => {
    renderAt(<SaleDetailPage />, '/sales/:id', '/sales/sale-1')

    // Export — every action consumes the ONE PDF artifact through a document
    // target that does not exist yet: REAL buttons, disabled.
    expect(button('Save PDF').disabled).toBe(true)
    expect(button('Share').disabled).toBe(true)
    expect(button('Print').disabled).toBe(true)

    // WhatsApp — a durable server-side send intent keyed by the route id;
    // the server re-resolves the invoice, so the action needs no client-side
    // row. Real and enabled immediately.
    expect(button('Send via WhatsApp').disabled).toBe(false)

    // Payment section — Receive Payment and the Payments dialog need the
    // sale row: real buttons, disabled.
    expect(button('Receive Payment').disabled).toBe(true)
    expect(button('Payments').disabled).toBe(true)

    // Payment Reminders needs only the route id (the dialog handles a null
    // sale) — available immediately.
    expect(button('Payment Reminders').disabled).toBe(false)

    // Invoice section (open year) — the row-gated write actions are real
    // buttons, disabled while unresolved.
    expect(button('Edit Invoice').disabled).toBe(true)
    expect(button('Cancel Invoice').disabled).toBe(true)
  })

  it('renders static "—" placeholders for ONLY the unresolved values (title, status badge, Customer/Date)', () => {
    renderAt(<SaleDetailPage />, '/sales/:id', '/sales/sale-1')

    // The static subtitle part renders immediately.
    expect(screen.getByText('Tax invoice')).toBeTruthy()

    // The metadata rows keep their labels while the VALUES are static dashes.
    expect(screen.getByText('Customer')).toBeTruthy()
    expect(screen.getByText('Date')).toBeTruthy()

    // The unresolved values render as static muted dashes — the header title,
    // the sidebar Customer value, the sidebar Date value (the status badge is
    // simply absent while pending). NO animated bars anywhere.
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3)
    expect(document.querySelectorAll('.skeleton-bar')).toHaveLength(0)
    expect(document.querySelectorAll('.skeleton-shimmer')).toHaveLength(0)

    // The sidebar metadata block is ONE loading region (aria-busy).
    expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(1)
  })
})

// ── Purchase detail ──────────────────────────────────────────────────────────

describe('PurchaseDetailPage — while the purchase row is unresolved', () => {
  it('renders the real page chrome with the real back button and document area', () => {
    renderAt(<PurchaseDetailPage />, '/purchases/:id', '/purchases/purchase-1')

    expect(button('Back to Purchases').disabled).toBe(false)
    expect(screen.getByText('Export')).toBeTruthy()
    expect(screen.getByText('WhatsApp')).toBeTruthy()
    expect(screen.getByText('Payment')).toBeTruthy()
    expect(screen.getByText('Purchase bill')).toBeTruthy()
    expect(document.querySelector('[style*="aspect-ratio"]')).not.toBeNull()
  })

  it('disables the row-dependent actions; WhatsApp stays available', () => {
    renderAt(<PurchaseDetailPage />, '/purchases/:id', '/purchases/purchase-1')

    expect(button('Save PDF').disabled).toBe(true)
    expect(button('Share').disabled).toBe(true)
    expect(button('Print').disabled).toBe(true)
    expect(button('Send via WhatsApp').disabled).toBe(false)
    expect(button('Pay Party').disabled).toBe(true)
    expect(button('Payments').disabled).toBe(true)

    // Only the unresolved value slots are static "—" placeholders — no bars.
    expect(document.querySelectorAll('.skeleton-bar')).toHaveLength(0)
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3)
  })
})

// ── Proforma detail ──────────────────────────────────────────────────────────

describe('ProformaDetailPage — while the quotation row is unresolved', () => {
  it('renders the real page chrome with the real back button and document area', () => {
    renderAt(<ProformaDetailPage />, '/proformas/:id', '/proformas/proforma-1')

    expect(button('Back to Proforma').disabled).toBe(false)
    expect(screen.getByText('Export')).toBeTruthy()
    expect(screen.getByText('WhatsApp')).toBeTruthy()
    // 'Quotation' appears both as the header's static subtitle part and as
    // the sidebar's Quotation section label — both render immediately.
    expect(screen.getAllByText('Quotation')).toHaveLength(2)
    expect(document.querySelector('[style*="aspect-ratio"]')).not.toBeNull()
  })

  it('renders the real lifecycle buttons disabled while the quotation status is unknown', () => {
    renderAt(<ProformaDetailPage />, '/proformas/:id', '/proformas/proforma-1')

    expect(button('Save PDF').disabled).toBe(true)
    expect(button('Share').disabled).toBe(true)
    expect(button('Print').disabled).toBe(true)
    expect(button('Send via WhatsApp').disabled).toBe(false)

    // The Quotation section's real active-state buttons, disabled until the
    // status resolves (the true state then renders, same as loaded behavior).
    expect(button('Convert to Sale').disabled).toBe(true)
    expect(button('Edit Quotation').disabled).toBe(true)
    expect(button('Void Quotation').disabled).toBe(true)

    // Only the unresolved value slots are static "—" placeholders — no bars.
    expect(document.querySelectorAll('.skeleton-bar')).toHaveLength(0)
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3)
  })
})
