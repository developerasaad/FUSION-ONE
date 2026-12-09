// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SalesPage row action menu — the final invoice action order and wiring.
 *
 * The row's ⋮ menu is the fullest expression of the shared invoice actions:
 *
 *   Receive Payment · Save PDF · Share via WhatsApp · Share · Print ·
 *   Cancel Invoice
 *
 * These tests pin, through the REAL shared behavior layer
 * (useInvoiceQuickActions over the real feature modules' mocks):
 *   - the exact action order and labels (Share via WhatsApp ≠ Share);
 *   - conditional visibility (Receive Payment only with due > 0 and an
 *     active invoice; Cancel Invoice only for an active invoice);
 *   - the wiring: generic Share invokes the native share of the PDF
 *     artifact, Share via WhatsApp queues the durable Message System send —
 *     neither ever invokes the other.
 *
 * Plus the page's IMMEDIATE loading surface: the header (title + real New
 * Sale action) and the real search toolbar render from frame 1 while the
 * list query is still pending — only the rows region skeletonizes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SalesPage from '@/pages/sales/SalesPage'

// ── Mocks ────────────────────────────────────────────────────────────────────


const salesMock = vi.hoisted(() => ({
  items: [] as any[],
  isLoading: false,
}))
const FY_ECHO = {
  id: 'fy-1',
  start_date: '2026-04-01',
  end_date: '2027-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2026–27',
}
const downloadInvoicePdfMock = vi.hoisted(() => vi.fn())
const printInvoicePdfMock = vi.hoisted(() => vi.fn())
const shareInvoicePdfMock = vi.hoisted(() => vi.fn())
const postSendInvoiceMock = vi.hoisted(() => vi.fn())
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), toast: vi.fn() }))

vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))
vi.mock('@/features/sales/api', () => ({
  // The server-paginated list contract: the page flattens query.data.pages
  // into rows and derives isReadOnly/fyLabel from the first page's fy echo.
  useSalesPage: () => ({
    data: {
      pages: [{ items: salesMock.items, page: { next_cursor: null, has_more: false }, fy: FY_ECHO }],
      pageParams: [''],
    },
    isLoading: salesMock.isLoading,
    isError: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  salesKeys: { detail: (id: string) => ['sale-detail', id] },
  fetchSaleDetail: vi.fn(),
}))
vi.mock('@/features/sales/mutations', () => ({
  cancelSale: vi.fn(),
  deleteSale: vi.fn(),
  createTradeInPurchaseBill: vi.fn(),
}))
vi.mock('@/features/invoice/download', () => ({ downloadInvoicePdf: downloadInvoicePdfMock }))
vi.mock('@/features/invoice/print', () => ({ printInvoicePdf: printInvoicePdfMock }))
vi.mock('@/features/invoice/share', () => ({ shareInvoicePdf: shareInvoicePdfMock }))
vi.mock('@/platform/messaging/http', () => ({
  sendSaleInvoice: postSendInvoiceMock,
  sendPurchaseInvoice: vi.fn(),
  sendProformaInvoice: vi.fn(),
}))
vi.mock('@/platform/messaging/job-stream', () => ({
  // The SSE observation is the manual-send layer's concern (pinned by its
  // own tests); the page test only pins the wiring up to the POST.
  observeMessageJob: vi.fn(() => () => {}),
}))
vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({
    toast: toastMock.toast,
    success: toastMock.success,
    error: toastMock.error,
    warning: vi.fn(),
    info: vi.fn(),
    remove: vi.fn(),
  }),
}))
vi.mock('@/components/payments/PaymentDialog', () => ({
  PaymentDialog: () => null,
}))

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

const SALE_UNPAID = {
  id: 's-1',
  bill_number: 'SAL-2027-28-0004',
  date: '2026-10-05',
  parties: { name: 'Aditya Singh' },
  final_total: '53000',
  paid: '0',
  due: '53000',
  status: 'paid' as string,
}
const SALE_CANCELLED = {
  id: 's-2',
  bill_number: 'SAL-2027-28-0002',
  date: '2026-10-04',
  parties: { name: 'Rahul Sharma' },
  final_total: '12000',
  paid: '0',
  due: '12000',
  status: 'cancelled',
}

/** The open action menu's item labels, in DOM order. */
function menuItemLabels(): string[] {
  const menu = document.querySelector('.menu-fade-in')
  if (!menu) return []
  return [...menu.querySelectorAll('button')].map((b) => b.textContent ?? '')
}

function openRowMenu(rowIndex = 0) {
  fireEvent.click(screen.getAllByRole('button', { name: 'More actions' })[rowIndex])
}

beforeEach(() => {
  vi.clearAllMocks()
  salesMock.items = [SALE_UNPAID]
  salesMock.isLoading = false
  downloadInvoicePdfMock.mockResolvedValue(undefined)
  printInvoicePdfMock.mockResolvedValue(undefined)
  shareInvoicePdfMock.mockResolvedValue(undefined)
  postSendInvoiceMock.mockResolvedValue({ success: true, jobId: 'j-1', status: 'pending', created: true, message: 'Message queued for delivery.' })
})

describe('SalesPage — the row action menu', () => {
  it('offers the actions in the canonical order with the clarified share labels', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><SalesPage /></MemoryRouter>
      </QueryClientProvider>,
    )

    await waitFor(() => {
      expect(screen.getAllByText('SAL-2027-28-0004').length).toBeGreaterThan(0)
    })

    openRowMenu()
    await waitFor(() => expect(menuItemLabels().length).toBeGreaterThan(0))

    // The final order/semantics: Receive Payment · Save PDF ·
    // Share via WhatsApp · Share · Print · Cancel Invoice.
    expect(menuItemLabels()).toEqual([
      'Receive Payment',
      'Save PDF',
      'Share via WhatsApp',
      'Share',
      'Print',
      'Cancel Invoice',
    ])
  })

  it('generic Share invokes the native PDF share — never the WhatsApp pipeline', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><SalesPage /></MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => {
      expect(screen.getAllByText('SAL-2027-28-0004').length).toBeGreaterThan(0)
    })

    openRowMenu()
    fireEvent.click(await screen.findByText('Share'))

    await waitFor(() => {
      expect(shareInvoicePdfMock).toHaveBeenCalledWith('s-1', 'sale', null)
    })
    expect(postSendInvoiceMock).not.toHaveBeenCalled()
    expect(downloadInvoicePdfMock).not.toHaveBeenCalled()
    expect(printInvoicePdfMock).not.toHaveBeenCalled()
  })

  it('Share via WhatsApp queues the durable Message System send — never the native share', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><SalesPage /></MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => {
      expect(screen.getAllByText('SAL-2027-28-0004').length).toBeGreaterThan(0)
    })

    openRowMenu()
    fireEvent.click(await screen.findByText('Share via WhatsApp'))

    await waitFor(() => {
      expect(postSendInvoiceMock).toHaveBeenCalledWith('s-1')
    })
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
    expect(downloadInvoicePdfMock).not.toHaveBeenCalled()
    expect(printInvoicePdfMock).not.toHaveBeenCalled()
    // Queue time is NOT success: only the neutral in-progress toast —
    // the truthful terminal outcome arrives via the SSE observation.
    await waitFor(() => {
      expect(toastMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'info', title: 'Sending Invoice…' }),
      )
    })
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('Save PDF invokes the PDF pipeline download; Print invokes the print', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><SalesPage /></MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => {
      expect(screen.getAllByText('SAL-2027-28-0004').length).toBeGreaterThan(0)
    })

    openRowMenu()
    fireEvent.click(await screen.findByText('Save PDF'))
    await waitFor(() => {
      expect(downloadInvoicePdfMock).toHaveBeenCalledWith('s-1', 'sale', null)
    })

    openRowMenu()
    fireEvent.click(await screen.findByText('Print'))
    await waitFor(() => {
      expect(printInvoicePdfMock).toHaveBeenCalledWith('s-1', 'sale', null)
    })
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
    expect(postSendInvoiceMock).not.toHaveBeenCalled()
  })

  it('conditional visibility: a cancelled invoice offers neither Receive Payment nor Cancel Invoice', async () => {
    salesMock.items = [SALE_CANCELLED]
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><SalesPage /></MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => {
      expect(screen.getAllByText('SAL-2027-28-0002').length).toBeGreaterThan(0)
    })

    openRowMenu()
    await waitFor(() => expect(menuItemLabels().length).toBeGreaterThan(0))

    expect(menuItemLabels()).toEqual([
      'Save PDF',
      'Share via WhatsApp',
      'Share',
      'Print',
    ])
  })
})

describe('SalesPage — the immediate loading surface', () => {
  it('renders the real header (title + New Sale) and the real toolbar while the list query is pending', () => {
    // The list query never resolves — the page stays in its pending state.
    salesMock.items = []
    salesMock.isLoading = true
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><SalesPage /></MemoryRouter>
      </QueryClientProvider>,
    )

    // Static UI is real from frame 1 — never a page-level skeleton swap.
    expect(screen.getByText('Sales')).toBeTruthy()
    // The subtitle labels the resolved FY from the response's fy echo —
    // no FY-list discovery (the backend's label convention, verbatim).
    expect(screen.getByText('FY 2026–27 · invoices and received payments')).toBeTruthy()
    // The action is a REAL button (never a skeleton bar); its prerequisite
    // (the working year) is resolved in this fixture, so it is enabled.
    const newSale = screen.getByRole('button', { name: /New Sale/i }) as HTMLButtonElement
    expect(newSale).toBeTruthy()
    expect(newSale.disabled).toBe(false)
    // The REAL search input renders while loading (not a placeholder bar).
    expect(screen.getByPlaceholderText('Search invoices or customers…')).toBeTruthy()
    // Only the rows region waits: geometry-matched skeleton rows.
    expect(document.querySelectorAll('tbody tr').length).toBeGreaterThan(0)
    // No data rows yet — the query is still pending.
    expect(screen.queryByText('SAL-2027-28-0004')).toBeNull()
  })
})
