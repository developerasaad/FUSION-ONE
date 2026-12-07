// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useInvoiceQuickActions — the ONE behavior layer shared by every invoice
 * list row menu.
 *
 * These tests pin the ACTION SEMANTICS — no action may accidentally invoke
 * another action's implementation:
 *
 *   savePdf          → downloadInvoicePdf (the PDF pipeline download)
 *   shareViaWhatsApp → sendSaleInvoice/Purchase/Proforma (the Message
 *                      System's durable send intent, by reference) with the
 *                      finalized manual-send contract: queue-time is NOT
 *                      success — a neutral in-progress toast, then the
 *                      truthful terminal outcome via the SSE observation
 *   share            → shareInvoicePdf (the native platform share of the
 *                      SAME PDF artifact — never the WhatsApp pipeline)
 *   print            → printInvoicePdf (the PDF pipeline + native print)
 *
 * plus the app's toast surfacing for each failure.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useInvoiceQuickActions } from '@/features/invoice/useInvoiceQuickActions'

// ── Feature-implementation mocks (the real hook runs against them) ──────────

const downloadInvoicePdfMock = vi.hoisted(() => vi.fn())
const printInvoicePdfMock = vi.hoisted(() => vi.fn())
const shareInvoicePdfMock = vi.hoisted(() => vi.fn())
const postSendInvoiceMock = vi.hoisted(() => vi.fn())
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), toast: vi.fn() }))

/** Captured SSE observations from the shared manual-send layer. */
type JobStreamHandlers = {
  onEvent: (event: { jobId: string; status: string }) => void
  onTerminal: (event: { jobId: string; status: string }) => void
  onConnectionError?: (reason: string) => void
}
const observeMessageJobMock = vi.hoisted(() => vi.fn())
const observations: Array<{ jobId: string; handlers: JobStreamHandlers }> = []

vi.mock('@/features/invoice/download', () => ({
  downloadInvoicePdf: downloadInvoicePdfMock,
}))
vi.mock('@/features/invoice/print', () => ({
  printInvoicePdf: printInvoicePdfMock,
}))
vi.mock('@/features/invoice/share', () => ({
  shareInvoicePdf: shareInvoicePdfMock,
}))
vi.mock('@/platform/messaging/http', () => ({
  sendSaleInvoice: postSendInvoiceMock,
  sendPurchaseInvoice: vi.fn(),
  sendProformaInvoice: vi.fn(),
}))
vi.mock('@/platform/messaging/job-stream', () => ({
  observeMessageJob: observeMessageJobMock,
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

const TARGET = { invoiceId: 'sale-1', invoiceType: 'sale' as const, billNumber: 'SAL-2027-28-0004' }

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

/** Test host — captures the hook's actions for direct invocation. */
let actions: ReturnType<typeof useInvoiceQuickActions>
function HookHost() {
  actions = useInvoiceQuickActions()
  return null
}

beforeEach(() => {
  vi.clearAllMocks()
  observations.length = 0
  observeMessageJobMock.mockImplementation((jobId: string, handlers: JobStreamHandlers) => {
    observations.push({ jobId, handlers })
    return () => {}
  })
  downloadInvoicePdfMock.mockResolvedValue(undefined)
  printInvoicePdfMock.mockResolvedValue(undefined)
  shareInvoicePdfMock.mockResolvedValue(undefined)
  postSendInvoiceMock.mockResolvedValue({
    success: true,
    jobId: 'j-1',
    status: 'pending',
    created: true,
    message: 'Message queued for delivery.',
  })
  render(
    <QueryClientProvider client={queryClient}>
      <HookHost />
    </QueryClientProvider>,
  )
})

describe('useInvoiceQuickActions — action semantics', () => {
  it('savePdf invokes ONLY the PDF pipeline download', async () => {
    await actions.savePdf(TARGET)

    // The canonical document-action layer routes the list target (no
    // version — list rows carry none) into the ONE download implementation.
    expect(downloadInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', null)
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
    expect(postSendInvoiceMock).not.toHaveBeenCalled()
    expect(printInvoicePdfMock).not.toHaveBeenCalled()
    // A successful save is a browser download — no toast.
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('shareViaWhatsApp queues ONLY the durable send; queue time is NOT success — the terminal outcome arrives via SSE', async () => {
    await actions.shareViaWhatsApp(TARGET)

    expect(postSendInvoiceMock).toHaveBeenCalledWith('sale-1')
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
    expect(downloadInvoicePdfMock).not.toHaveBeenCalled()
    expect(printInvoicePdfMock).not.toHaveBeenCalled()

    // The SSE observation opened for the durable job.
    await waitFor(() => expect(observations.length).toBe(1))
    expect(observations[0].jobId).toBe('j-1')

    // Queue time shows ONLY the neutral in-progress toast — never a
    // success claim (HTTP 202 means queued, not delivered).
    expect(toastMock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'info', title: 'Sending Invoice…' }),
    )
    expect(toastMock.success).not.toHaveBeenCalled()

    // The terminal observation produces the truthful success feedback.
    observations[0].handlers.onTerminal({ jobId: 'j-1', status: 'succeeded' })
    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith('Invoice sent successfully.')
    })
  })

  it('share invokes ONLY the native platform share of the PDF artifact', async () => {
    await actions.share(TARGET)

    expect(shareInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', null)
    expect(postSendInvoiceMock).not.toHaveBeenCalled()
    expect(downloadInvoicePdfMock).not.toHaveBeenCalled()
    expect(printInvoicePdfMock).not.toHaveBeenCalled()
    // The native share sheet is the feedback — no application toast on success.
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('print invokes ONLY the PDF pipeline print', async () => {
    await actions.print(TARGET)

    expect(printInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', null)
    expect(downloadInvoicePdfMock).not.toHaveBeenCalled()
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
    expect(postSendInvoiceMock).not.toHaveBeenCalled()
  })

  it("surfaces each action's failure through the app's toast", async () => {
    downloadInvoicePdfMock.mockRejectedValue(new Error('Invoice data unavailable.'))
    shareInvoicePdfMock.mockRejectedValue(new Error('This browser cannot share files. Use Save PDF instead.'))
    printInvoicePdfMock.mockRejectedValue(new Error('The browser could not open the print preview.'))
    postSendInvoiceMock.mockRejectedValue(new Error('WhatsApp not connected'))  // raw text is replaced by the friendly fallback

    await actions.savePdf(TARGET)
    await actions.share(TARGET)
    await actions.print(TARGET)
    await actions.shareViaWhatsApp(TARGET)

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith('PDF Failed', 'Invoice data unavailable.')
      expect(toastMock.error).toHaveBeenCalledWith(
        'Share Failed',
        'This browser cannot share files. Use Save PDF instead.',
      )
      expect(toastMock.error).toHaveBeenCalledWith('Print Failed', 'The browser could not open the print preview.')
      expect(toastMock.error).toHaveBeenCalledWith('WhatsApp send failed', 'Unable to send invoice')
    })
  })
})
