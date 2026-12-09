// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentDetailsManageDialog — the ONE UPI payment destination configuration
 * (now a Settings dialog with one coherent "Save changes" action).
 *
 * These tests pin the dialog's contract:
 *   - the settings render: Enable Pay now switch, UPI ID field, QR preview;
 *   - the QR upload stays a SEPARATE operation (the mandate explicitly
 *     allows this — a multipart upload that genuinely requires its own
 *     endpoint);
 *   - the "Save changes" footer persists the UPI ID and the enabled flag
 *     together (the backend accepts a partial patch); it is gated by a
 *     dirty check and an enable-completeness guard;
 *   - enabling is blocked client-side while incomplete (the backend is the
 *     authority and re-validates);
 *   - QR replacement: ONE multipart call to
 *     POST /api/message/payment-details/qr (the server owns upload,
 *     verification, the asset switch and superseded-object cleanup); the
 *     returned fresh view is written into the payment-details query cache;
 *     a failed upload persists NOTHING (no orphan cleanup exists
 *     client-side);
 *   - obsolete method surfaces do NOT exist: no bank fields, no per-method
 *     toggles, no chooser preview.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PaymentDetailsManageDialog } from '@/features/settings/PaymentDetailsManageDialog'

// ── Provider / feature mocks ────────────────────────────────────────────────

const detailsMock = vi.hoisted(() => ({ data: null as unknown, isLoading: false }))
const updateMock = vi.hoisted(() => vi.fn())
const apiUploadMock = vi.hoisted(() => vi.fn())

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => ({
    user: { id: 'u1', email: 'owner@test' },
    appUser: { id: 'u1', email: 'owner@test', userType: 'owner' },
    isOwner: true,
    signOut: vi.fn(),
  }),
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

vi.mock('@/features/messaging/queries', () => ({
  messagingKeys: {
    paymentDetails: ['messaging', 'payment-details'],
    overview: ['messaging', 'overview'],
  },
  usePaymentDetails: () => detailsMock,
  useUpdatePaymentDetails: () => ({ mutate: updateMock, isPending: false }),
}))

vi.mock('@/platform/api/client', () => ({
  apiUpload: apiUploadMock,
}))

function setDetails(overrides: Record<string, unknown> = {}) {
  detailsMock.data = {
    paymentDetails: {
      enabled: true,
      upiId: 'fusiongadget@upi',
      qrConfigured: true,
      qrPreviewUrl: 'https://backend.fusionone/api/message/payment-details/qr/preview?token=old',
      updatedAt: '2026-10-28T10:00:00Z',
      ...overrides,
    },
  }
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const setQueryDataSpy = vi.spyOn(client, 'setQueryData')
  const invalidateSpy = vi.spyOn(client, 'invalidateQueries')
  const result = render(
    <QueryClientProvider client={client}>
      <PaymentDetailsManageDialog isOpen onClose={() => {}} />
    </QueryClientProvider>,
  )
  return { setQueryDataSpy, invalidateSpy, ...result }
}

beforeEach(() => {
  vi.clearAllMocks()
  detailsMock.isLoading = false
  setDetails()
  updateMock.mockImplementation((_patch: unknown, options?: { onSuccess?: () => void }) => {
    options?.onSuccess?.()
  })
})

describe('PaymentDetailsSection — settings render', () => {
  it('renders its heading + real structure while the details query pends (never a whole-card replacement)', () => {
    detailsMock.isLoading = true
    detailsMock.data = null
    renderSection()
    // The static dialog title + section descriptions render…
    expect(screen.getByRole('heading', { name: 'Payment details' })).toBeTruthy()
    expect(screen.getByText('Enable Pay now')).toBeTruthy()
    expect(screen.getByText('UPI ID')).toBeTruthy()
    expect(screen.getByText('QR code')).toBeTruthy()
    expect(screen.getByText('PNG or JPEG, up to 2 MB.')).toBeTruthy()
    // …the REAL controls render DISABLED while their values are unresolved
    // (never switch-/input-shaped bars)…
    const toggle = screen.getByRole('switch', { name: 'Payment details enabled' }) as HTMLButtonElement
    expect(toggle.disabled).toBe(true)
    const upi = screen.getByLabelText(/UPI ID/i) as HTMLInputElement
    expect(upi.disabled).toBe(true)
    // …the real action buttons render DISABLED while their data pends…
    expect((screen.getByRole('button', { name: /upload qr/i }) as HTMLButtonElement).disabled).toBe(true)
    // Save changes is disabled while pending (nothing dirty yet).
    expect((screen.getByRole('button', { name: /save changes/i }) as HTMLButtonElement).disabled).toBe(true)
    // …and the ONLY placeholder is the QR preview tile (an image — one bar).
    expect(document.querySelectorAll('.skeleton-bar')).toHaveLength(1)
    expect(screen.getByText('Loading payment details…')).toBeTruthy() // sr-only status
  })

  it('renders the Enable switch, the UPI ID field and the QR preview', () => {
    renderSection()
    const toggle = screen.getByRole('switch', { name: 'Payment details enabled' }) as HTMLButtonElement
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    const upiInput = screen.getByLabelText(/UPI ID/i) as HTMLInputElement
    expect(upiInput.value).toBe('fusiongadget@upi')
    const preview = screen.getByAltText('Payment QR code preview') as HTMLImageElement
    expect(preview.src).toContain('payment-details')
    expect(screen.getByText('Replace QR')).toBeTruthy()
  })

  it('has NO obsolete method surfaces (no bank fields, no method toggles)', () => {
    renderSection()
    // No bank-account configuration fields.
    expect(screen.queryByLabelText(/Account number/i)).toBeNull()
    expect(screen.queryByLabelText(/IFSC/i)).toBeNull()
    expect(screen.queryByLabelText(/Payee/i)).toBeNull()
    // No per-method cards/toggles: the old method titles and "Offered"
    // toggles are gone (ONE destination, ONE enable toggle).
    expect(screen.queryByText('Bank Account')).toBeNull()
    expect(screen.queryByText('UPI QR', { selector: 'p, span, h1, h2, h3, h4, label' })).toBeNull()
    expect(screen.queryByLabelText(/Offer .* in Pay Now messages/i)).toBeNull()
  })

  it('shows the empty QR state when nothing is configured', () => {
    setDetails({ enabled: false, qrConfigured: false, qrPreviewUrl: null, upiId: null })
    renderSection()
    expect(screen.getByLabelText('No QR image configured')).toBeTruthy()
    expect(screen.getByText('Upload QR')).toBeTruthy()
  })
})

describe('PaymentDetailsSection — Save changes (one coherent save)', () => {
  it('is disabled when nothing is dirty', () => {
    renderSection()
    expect((screen.getByRole('button', { name: /save changes/i }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('is enabled when the UPI ID changes', () => {
    renderSection()
    fireEvent.change(screen.getByLabelText(/UPI ID/i), { target: { value: 'shop@okhdfcbank' } })
    expect((screen.getByRole('button', { name: /save changes/i }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('sends the UPI ID patch when only UPI changed', () => {
    renderSection()
    fireEvent.change(screen.getByLabelText(/UPI ID/i), { target: { value: 'shop@okhdfcbank' } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    expect(updateMock).toHaveBeenCalledWith(
      { upiId: 'shop@okhdfcbank' },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    )
  })

  it('sends the enabled patch when only the toggle changed', () => {
    renderSection()
    fireEvent.click(screen.getByRole('switch', { name: 'Payment details enabled' }))
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    expect(updateMock).toHaveBeenCalledWith(
      { enabled: false },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    )
  })

  it('sends both upiId and enabled in one patch when both changed', () => {
    renderSection()
    fireEvent.change(screen.getByLabelText(/UPI ID/i), { target: { value: 'shop@okhdfcbank' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Payment details enabled' }))
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    expect(updateMock).toHaveBeenCalledWith(
      { upiId: 'shop@okhdfcbank', enabled: false },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    )
  })

  it('blocks enabling while the configuration is incomplete (UPI missing)', () => {
    setDetails({ enabled: false, qrConfigured: true, qrPreviewUrl: 'https://x/qr', upiId: null })
    renderSection()
    fireEvent.click(screen.getByRole('switch', { name: 'Payment details enabled' }))
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    // No mutation fired — the incomplete configuration never reaches the API.
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed UPI ID without any API call', () => {
    renderSection()
    fireEvent.change(screen.getByLabelText(/UPI ID/i), { target: { value: 'not-a-upi-id' } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    expect(updateMock).not.toHaveBeenCalled()
  })
})

describe('PaymentDetailsSection — QR replacement (one server-owned step)', () => {
  it('uploads through the ONE qr endpoint and writes the returned fresh view into the cache', async () => {
    const freshDetails = {
      enabled: true,
      upiId: 'fusiongadget@upi',
      qrConfigured: true,
      qrPreviewUrl: 'https://backend.fusionone/api/message/payment-details/qr/preview?token=new',
      updatedAt: '2026-10-29T10:00:00Z',
    }
    apiUploadMock.mockResolvedValue({ paymentDetails: freshDetails })
    const { setQueryDataSpy, invalidateSpy } = renderSection()
    const file = new File(['qr-bytes'], 'qr.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('Choose a replacement QR image'), { target: { files: [file] } })

    // ONE multipart call — the server owns upload, verification, the asset
    // switch and the superseded-object cleanup.
    await waitFor(() => expect(apiUploadMock).toHaveBeenCalledTimes(1))
    expect(apiUploadMock).toHaveBeenCalledWith('/api/message/payment-details/qr', file)
    // The plain settings save is NOT part of the QR flow.
    expect(updateMock).not.toHaveBeenCalled()

    // The returned fresh view (with the new preview URL) lands in the cache.
    await waitFor(() =>
      expect(setQueryDataSpy).toHaveBeenCalledWith(['messaging', 'payment-details'], {
        paymentDetails: freshDetails,
      }),
    )
    const invalidated = invalidateSpy.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey))
    expect(invalidated).toContain(JSON.stringify(['messaging', 'payment-details']))
    expect(invalidated).toContain(JSON.stringify(['messaging', 'overview']))
  })

  it('surfaces a failed upload and persists NOTHING (no orphan cleanup exists)', async () => {
    apiUploadMock.mockRejectedValue(new Error('the image could not be stored'))
    const { setQueryDataSpy } = renderSection()
    const file = new File(['qr-bytes'], 'qr.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('Choose a replacement QR image'), { target: { files: [file] } })

    await waitFor(() => expect(apiUploadMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(setQueryDataSpy).not.toHaveBeenCalled())
    // The settings patch never happens — the failed upload switched nothing.
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('rejects non-PNG/JPEG images before any upload', () => {
    renderSection()
    const file = new File(['gif'], 'qr.gif', { type: 'image/gif' })
    fireEvent.change(screen.getByLabelText('Choose a replacement QR image'), { target: { files: [file] } })
    expect(apiUploadMock).not.toHaveBeenCalled()
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('rejects images over 2 MB before any upload', () => {
    renderSection()
    const file = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'qr.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('Choose a replacement QR image'), { target: { files: [file] } })
    expect(apiUploadMock).not.toHaveBeenCalled()
    expect(updateMock).not.toHaveBeenCalled()
  })
})
