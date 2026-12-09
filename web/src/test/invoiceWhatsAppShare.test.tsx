// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * InvoiceWhatsAppShare — the invoice-detail sidebar WhatsApp send button.
 *
 * Pins the send UX contract (mandate "Fix the WhatsApp send UX in the Invoice
 * Detail page sidebar"):
 *   1. idle button shows "Send via WhatsApp";
 *   2. after click, the button itself shows "Sending…";
 *   3. the spinner is INSIDE the button (a child element, not a sibling status row);
 *   4. the button is disabled while the active submission is in flight;
 *   5. NO separate "Sending…" / messaging-status row exists below the button
 *      (no queued/sent/awaiting-delivery/delivered/failed/ambiguous/provider-code
 *      status strip);
 *   6. after the submission completes, the button returns to the idle label;
 *   7. the existing toast behavior remains unchanged (failure surfaces the
 *      actionable error; the shared manual-send layer owns terminal toasts).
 *
 * The component is shared by the Sale, Purchase, and Proforma invoice-detail
 * pages (all render InvoiceSidebar → InvoiceWhatsAppShare), so this one test
 * covers the shared behavior.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

// ── Mocks ────────────────────────────────────────────────────────────────────

// The shared manual-send hook: capture the invoke() call and return a promise
// the test controls. The send runner holds the active-submission state; we
// resolve it on demand so the "Sending…" state is observable (a synchronous
// resolve would flip isSending back before the assertion runs).
let resolveSend: ((v: unknown) => void) | null = null
const sendMock = vi.fn(async (invoke: () => Promise<unknown>) => {
  await invoke()
  return new Promise((resolve) => {
    resolveSend = resolve
  })
})
vi.mock('@/features/messaging/useManualMessageSend', () => ({
  useManualMessageSend: () => ({ send: sendMock }),
}))

// The HTTP send functions: resolve immediately (the 202 is returned; the
// active-submission state is what we test, not the network).
vi.mock('@/platform/messaging/http', () => ({
  sendSaleInvoice: vi.fn(async () => ({ jobId: undefined })),
  sendPurchaseInvoice: vi.fn(async () => ({ jobId: undefined })),
  sendProformaInvoice: vi.fn(async () => ({ jobId: undefined })),
}))

// The toast: capture calls so we assert failure behavior is unchanged.
const errorToast = vi.fn()
const successToast = vi.fn()
const infoToast = vi.fn()
vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ error: errorToast, success: successToast, toast: infoToast }),
}))

// The friendly error formatter: pass-through so the toast assertion is stable.
vi.mock('@/features/messaging/whatsappErrors', () => ({
  friendlySendFailure: (_cause: unknown, fallback: string) => fallback,
}))

import { InvoiceWhatsAppShare } from '@/components/invoice/InvoiceWhatsAppShare'

function renderShare(invoiceType: 'sale' | 'purchase' | 'proforma' = 'sale') {
  return render(
    <InvoiceWhatsAppShare invoiceId="inv-1" invoiceType={invoiceType} invoiceNumber="SAL-1" />,
  )
}

beforeEach(() => {
  sendMock.mockClear()
  errorToast.mockClear()
  successToast.mockClear()
  infoToast.mockClear()
  resolveSend = null
})

/** Resolves the in-flight send so the button returns to idle. */
async function completeSend() {
  if (resolveSend) {
    resolveSend(undefined)
    resolveSend = null
  }
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send via WhatsApp' })).toBeTruthy())
}

describe('InvoiceWhatsAppShare — send button UX', () => {
  it('shows "Send via WhatsApp" when idle', () => {
    renderShare()
    expect(screen.getByRole('button', { name: 'Send via WhatsApp' })).toBeTruthy()
  })

  it('shows "Sending…" inside the button after click (not a separate row)', async () => {
    renderShare()
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))

    // The button's own accessible name becomes "Sending…" — there is only
    // ONE button and it carries the active label, not a separate status row.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy()
    })
    // Exactly one button in the component (no separate status row renders).
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('renders the spinner INSIDE the button (a child element)', async () => {
    const { container } = renderShare()
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy()
    })

    // The spinner is a child <span> inside the <button> (the only <button> in
    // the component). It carries the animate-spin class.
    const button = screen.getByRole('button', { name: 'Sending…' })
    const spinner = button.querySelector('span.animate-spin')
    expect(spinner).not.toBeNull()
    // Sanity: the spinner is a DIRECT child of the button, not a sibling.
    expect(button.contains(spinner)).toBe(true)
    // The container has exactly one <button> (no status row).
    expect(container.querySelectorAll('button')).toHaveLength(1)
  })

  it('disables the button while the active submission is in flight', async () => {
    renderShare()
    const button = screen.getByRole('button', { name: 'Send via WhatsApp' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)

    fireEvent.click(button)

    await waitFor(() => {
      expect((screen.getByRole('button', { name: 'Sending…' }) as HTMLButtonElement).disabled).toBe(true)
    })
  })

  it('renders NO separate Sending…/queued/sent/delivered/failed status row below the button', async () => {
    const { container } = renderShare()
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy())

    // The component renders exactly ONE element with a role/status-related
    // structure: the button itself. No [role="status"], no sibling <div> with
    // the durable message status text.
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(0)
    // No text content outside the button (the only text node is the button's
    // own label + the spinner).
    const directTextChildren = Array.from(container.childNodes).filter(
      (n) => n.nodeType === Node.ELEMENT_NODE,
    )
    expect(directTextChildren).toHaveLength(1)
    expect((directTextChildren[0] as HTMLElement).tagName).toBe('BUTTON')
  })

  it('returns to "Send via WhatsApp" after the submission completes', async () => {
    renderShare()
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))

    // While active: "Sending…".
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy())

    // Complete the 202 → isSending flips back to false.
    await completeSend()

    // After the 202 resolves: the button returns to the idle label.
    expect(screen.getByRole('button', { name: 'Send via WhatsApp' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sending…' })).toBeNull()
    // The spinner is gone (the WhatsApp icon is back).
    const button = screen.getByRole('button', { name: 'Send via WhatsApp' })
    expect(button.querySelector('span.animate-spin')).toBeNull()
  })

  it('existing toast behavior is unchanged — a send failure surfaces the actionable error', async () => {
    // Make the shared send runner reject so the catch branch fires.
    sendMock.mockRejectedValueOnce(new Error('boom'))
    renderShare()
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))

    await waitFor(() => expect(errorToast).toHaveBeenCalledTimes(1))
    expect(errorToast).toHaveBeenCalledWith(
      'WhatsApp send failed',
      'Unable to send invoice',
    )
    // The button still returns to idle after the failure.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send via WhatsApp' })).toBeTruthy())
  })

  it('works for purchase and proforma invoice types (the shared sidebar covers all three)', async () => {
    for (const type of ['purchase', 'proforma'] as const) {
      const { unmount } = renderShare(type)
      expect(screen.getByRole('button', { name: 'Send via WhatsApp' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy())
      await completeSend()
      unmount()
    }
  })
})
