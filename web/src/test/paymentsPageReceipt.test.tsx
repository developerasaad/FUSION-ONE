// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The PaymentsPage receipt-send contract (P10 / Phase 5, mandate §36 + §53):
 * the LAST manual-send surface joins the ONE behavior — no queue-time
 * success claim at HTTP 202, "Already sending" attaches to the existing
 * durable job, and the row shows the active "Sending…" language.
 *
 * The page fixture mirrors the REAL Money Register contract under the
 * backend-authoritative architecture (GET /api/payments?direction=…&limit=…
 * → { items, page, fy } rows with parties/bank_accounts/payment_modes/sales
 * embeds — payments/service.go). Normal operation carries NO fy parameter
 * (the backend resolves the open year); the historical ?fy= URL intent
 * comes from useHistoricalFY.
 *
 * Plus the page's IMMEDIATE loading surface: the real segmented tabs and
 * the real toolbar render from frame 1 while the register is pending.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sendPaymentInReceipt: vi.fn(),
  sendPaymentOutReceipt: vi.fn(),
  observeMessageJob: vi.fn(),
  apiFetch: vi.fn(),
}))

vi.mock('@/platform/messaging/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/messaging/http')>()),
  sendPaymentInReceipt: mocks.sendPaymentInReceipt,
  sendPaymentOutReceipt: mocks.sendPaymentOutReceipt,
}))

vi.mock('@/platform/messaging/job-stream', () => ({
  observeMessageJob: mocks.observeMessageJob,
}))

vi.mock('@/platform/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/api/client')>()),
  apiFetch: mocks.apiFetch,
}))

const FY_ECHO = {
  id: 'fy-1',
  start_date: '2026-04-01',
  end_date: '2027-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2026–27',
}

vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))

import PaymentsPage from '@/pages/payments/PaymentsPage'

const toastMock = vi.hoisted(() => ({
  toast: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => toastMock,
}))

/** One Money Register register row (the backend's PaymentInRow shape). */
function paymentInRow() {
  return {
    id: 'pay-in-1',
    date: '2026-10-01',
    amount: 2500,
    sale_id: 'sale-1',
    parties: { id: 'party-1', name: 'Priya Verma' },
    bank_accounts: { name: 'HDFC' },
    payment_modes: { name: 'UPI' },
    sales: { bill_number: 'SAL-2026-27-0001' },
  }
}

/** The bounded register response envelope (RegisterPage wire shape). */
function registerPage(rows: unknown[]) {
  return { items: rows, page: { next_cursor: null, has_more: false }, fy: FY_ECHO }
}

beforeEach(() => {
  vi.clearAllMocks()
  // The page's own reads: the direction-scoped Money Register in one
  // bounded request, plus a safe fallback for any ancillary read (none
  // should fire for these scenarios).
  mocks.apiFetch.mockImplementation(async (path: string) => {
    if (path.includes('/api/payments')) {
      return registerPage([])
    }
    return {}
  })
})

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PaymentsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the PaymentsPage receipt send (the ONE manual-send contract)', () => {
  it('a 202 queue acceptance is NOT success: neutral Sending… feedback + job observation', async () => {
    // One register row so the Send Receipt button renders.
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path.includes('/api/payments')) {
        return registerPage([paymentInRow()])
      }
      return {}
    })
    // 202-equivalent: created with a durable job id.
    mocks.sendPaymentInReceipt.mockResolvedValue({
      success: true,
      created: true,
      jobId: 'job-1',
      status: 'pending',
    })
    mocks.observeMessageJob.mockImplementation(() => {
      // Hold the observation open (the terminal outcome arrives later).
      return () => undefined
    })

    renderPage()
    const [button] = await screen.findAllByRole("button", { name: /Send receipt for Priya Verma/i })
    fireEvent.click(button)

    await waitFor(() => {
      expect(mocks.sendPaymentInReceipt).toHaveBeenCalledWith('pay-in-1')
    })
    // Queue time is NOT success — only the neutral in-progress toast.
    await waitFor(() => {
      expect(toastMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'info', title: 'Sending Payment receipt…' }),
      )
    })
    expect(toastMock.success).not.toHaveBeenCalled()
    // The durable job is observed for the truthful terminal outcome.
    expect(mocks.observeMessageJob).toHaveBeenCalledWith('job-1', expect.anything())
  })

  it('"Already sending" attaches to the existing durable job (no separate exception path)', async () => {
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path.includes('/api/payments')) {
        return registerPage([paymentInRow()])
      }
      return {}
    })
    // Re-use response: created:false with the EXISTING job's id.
    mocks.sendPaymentInReceipt.mockResolvedValue({
      success: true,
      created: false,
      jobId: 'job-existing',
      status: 'processing',
    })
    mocks.observeMessageJob.mockReturnValue(() => undefined)

    renderPage()
    const [button] = await screen.findAllByRole("button", { name: /Send receipt for Priya Verma/i })
    fireEvent.click(button)

    await waitFor(() => {
      // The SAME neutral in-progress feedback attaches to the existing job.
      expect(toastMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'info', title: 'Sending Payment receipt…' }),
      )
    })
    expect(mocks.observeMessageJob).toHaveBeenCalledWith('job-existing', expect.anything())
    // No queue-time success and no surface-specific "queued" wording.
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('an HTTP failure shows the friendly product-level failure text', async () => {
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path.includes('/api/payments')) {
        return registerPage([paymentInRow()])
      }
      return {}
    })
    mocks.sendPaymentInReceipt.mockRejectedValue(
      Object.assign(new Error('The party has no valid WhatsApp number on record.'), {
        code: 'PARTY_PHONE_MISSING',
      }),
    )

    renderPage()
    const [button] = await screen.findAllByRole("button", { name: /Send receipt for Priya Verma/i })
    fireEvent.click(button)

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        'Receipt failed',
        'This party has no valid WhatsApp number.',
      )
    })
  })

  it('renders the REAL tabs and toolbar while the register is still pending (no page-level skeleton)', () => {
    // The Money Register never resolves — the page stays in its pending state.
    mocks.apiFetch.mockImplementation(() => new Promise(() => {}))

    renderPage()

    // Static UI is real from frame 1 — never gray placeholder bars.
    expect(screen.getByText('Payments')).toBeTruthy()
    expect(screen.getByText('Received and made payments')).toBeTruthy()
    // The REAL segmented tab selector renders while pending, with the
    // active tab (Payments In) preserved.
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map(t => t.textContent)).toEqual(['Payments In', 'Payments Out'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    // The REAL toolbar: the server-side search input. The party filter is
    // GONE — the register backend has no party parameter (server search
    // replaced the client-side filter).
    expect(screen.getByPlaceholderText('Search by party or bill number')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'All Parties' })).toBeNull()
    // Only the rows region waits: geometry-matched skeleton rows.
    expect(document.querySelectorAll('tbody tr').length).toBeGreaterThan(0)
  })
})
