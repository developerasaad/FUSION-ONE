// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartyFormModal — the Add Party dialog with its optional initial document.
 *
 * These tests pin the creation-time document shortcut:
 *   - the Add Party dialog offers an OPTIONAL document section;
 *   - a document can be selected and removed before saving;
 *   - creating a party WITHOUT a document works exactly as before;
 *   - the selected initial document is uploaded through the EXISTING
 *     party-document backend and associated with the NEW party;
 *   - a failed document upload is SURFACED clearly — the party is still
 *     created, still returned to the caller, and the user is directed to
 *     Party Detail → Documents (never a silent success, never a deleted
 *     party);
 *   - the Edit Party dialog has no document section (administration lives
 *     on Party Detail only).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { PartyFormModal } from '@/components/parties/PartyFormModal'

// ── Mocks ────────────────────────────────────────────────────────────────────

const uploadDocumentMock = vi.hoisted(() => vi.fn())
const invalidateDocumentsMock = vi.hoisted(() => vi.fn())
const { apiFetchMock, ApiErrorMock } = vi.hoisted(() => {
  /** The canonical backend error as the form's error mapping sees it. */
  class ApiErrorMock extends Error {
    code: string
    status: number
    requestId: string | null
    constructor(message: string, code: string, status: number, requestId: string | null) {
      super(message)
      this.code = code
      this.status = status
      this.requestId = requestId
    }
  }
  return { apiFetchMock: vi.fn(), ApiErrorMock }
})
const toastMock = vi.hoisted(() => ({
  toast: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/platform/api/client', () => ({
  apiFetch: apiFetchMock,
  ApiError: ApiErrorMock,
}))

vi.mock('@/features/party-documents/api', () => ({
  uploadPartyDocument: uploadDocumentMock,
}))

vi.mock('@/features/invalidate', () => ({
  invalidatePartyDocuments: invalidateDocumentsMock,
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => toastMock,
}))

/** The server's party rows (POST/PUT return them as {party}). */
const PARTY_ROW = { id: 'party-9', name: 'Acme Corp', number: '919876543210', address: null }
const NEW_PARTY_ROW = { id: 'party-new', name: 'New Party', number: '919876543211', address: null }
/** What onSuccess receives for a created party (null address → omitted). */
const NEW_PARTY = { id: 'party-new', name: 'New Party', number: '919876543211' }

beforeEach(() => {
  vi.clearAllMocks()
  apiFetchMock.mockImplementation(async (path: string, options?: { method?: string }) => {
    const method = options?.method ?? 'GET'
    if (path === '/api/parties' && method === 'POST') return { party: NEW_PARTY_ROW }
    if (path === '/api/parties/party-9' && method === 'PUT') return { party: PARTY_ROW }
    throw new Error(`unexpected request ${method} ${path}`)
  })
  uploadDocumentMock.mockResolvedValue({ id: 'doc-new' })
})

const fillRequired = () => {
  fireEvent.change(screen.getByPlaceholderText('e.g. Acme Corp'), { target: { value: 'New Party' } })
  fireEvent.change(screen.getByPlaceholderText('98765 43210'), { target: { value: '98765 43210' } })
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Party' }))

describe('PartyFormModal — optional initial document', () => {
  it('offers the optional document section on Add Party', () => {
    render(<MemoryRouter><PartyFormModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} /></MemoryRouter>)

    expect(screen.getByText('Document')).toBeTruthy()
    expect(screen.getByText('Select Document')).toBeTruthy()
    expect(screen.getByText(/JPG, PNG, WebP or PDF · Optional/i)).toBeTruthy()
    // The supported-types file picker exists.
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(input).toBeTruthy()
    expect(input.accept).toBe('image/jpeg,image/png,image/webp,.pdf')
  })

  it('a selected document is shown by name and can be removed', () => {
    render(<MemoryRouter><PartyFormModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} /></MemoryRouter>)

    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['id-card'], 'id-card.pdf', { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [file] } })

    expect(screen.getByText('id-card.pdf')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove selected document' }))
    expect(screen.queryByText('id-card.pdf')).toBeNull()
    expect(screen.getByText('Select Document')).toBeTruthy()
  })

  it('creates the party correctly WITHOUT a document (existing behavior)', async () => {
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    render(<MemoryRouter><PartyFormModal isOpen onClose={onClose} onSuccess={onSuccess} /></MemoryRouter>)

    fillRequired()
    save()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(NEW_PARTY))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    // No document upload was attempted.
    expect(uploadDocumentMock).not.toHaveBeenCalled()
    expect(toastMock.success).toHaveBeenCalledWith('Success', 'Party added successfully.')
  })

  it('uploads the selected initial document for the newly created party', async () => {
    const onSuccess = vi.fn()
    render(<MemoryRouter><PartyFormModal isOpen onClose={vi.fn()} onSuccess={onSuccess} /></MemoryRouter>)

    fillRequired()
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['id-card'], 'id-card.pdf', { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [file] } })
    save()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(NEW_PARTY))
    // The document went through the EXISTING party-document backend, for
    // the NEW party's id.
    await waitFor(() => {
      expect(uploadDocumentMock).toHaveBeenCalledTimes(1)
      expect(uploadDocumentMock).toHaveBeenCalledWith(NEW_PARTY.id, file)
    })
    // The party's document list cache is refreshed.
    expect(invalidateDocumentsMock).toHaveBeenCalledWith(NEW_PARTY.id)
  })

  it('a failed document upload is surfaced — the party remains usable', async () => {
    uploadDocumentMock.mockRejectedValue(new Error('File too large'))
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    render(<MemoryRouter><PartyFormModal isOpen onClose={onClose} onSuccess={onSuccess} /></MemoryRouter>)

    fillRequired()
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'doc.pdf', { type: 'application/pdf' })] } })
    save()

    // The party IS created and IS returned to the caller (it remains usable).
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(NEW_PARTY))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    // The failure is surfaced clearly — never a silent success.
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        'Document Not Saved',
        expect.stringContaining('Party Detail → Documents'),
      )
    })
    expect(toastMock.error.mock.calls[0][1]).toContain('File too large')
    expect(toastMock.error.mock.calls[0][1]).toContain('The party was created')
    // The success toast is NOT shown for the document path.
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('the Edit Party dialog has NO document section', () => {
    render(
      <MemoryRouter>
        <PartyFormModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} initialData={PARTY_ROW as any} />
      </MemoryRouter>,
    )

    expect(screen.getByText('Edit Party')).toBeTruthy()
    expect(screen.queryByText('Select Document')).toBeNull()
    expect(document.querySelector('input[type="file"]')).toBeNull()
  })
})

// ─── Phone-in-use (the canonical-phone uniqueness invariant) ────────────────

describe('PartyFormModal — duplicate phone surfaces inline next to the field', () => {
  /** The server's friendly duplicate-phone rejection (the DB invariant,
   *  surfaced through the Go API's error envelope). */
  const DUP_ERROR = () =>
    new ApiErrorMock('This phone number is already assigned to another party.', 'PARTY_PHONE_ALREADY_IN_USE', 409, null)
  /** A concurrent-race rejection carrying the same domain message under a
   *  different code — the SAME domain condition, detected by message. */
  const RACE_ERROR = () =>
    new ApiErrorMock('This phone number is already assigned to another party.', '23505', 409, null)

  it('a create collision shows the friendly error next to the phone field (no raw backend error, no toast)', async () => {
    apiFetchMock.mockRejectedValueOnce(DUP_ERROR())
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    render(<MemoryRouter><PartyFormModal isOpen onClose={onClose} onSuccess={onSuccess} /></MemoryRouter>)

    fillRequired()
    save()

    await waitFor(() => {
      expect(screen.getByText('This phone number is already assigned to another party.')).toBeTruthy()
    })
    // The modal stays open; the party was not created.
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    // No generic error toast (the inline field error is the surface).
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('a race-shaped rejection maps to the SAME friendly inline message', async () => {
    apiFetchMock.mockRejectedValueOnce(RACE_ERROR())
    render(<MemoryRouter><PartyFormModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} /></MemoryRouter>)

    fillRequired()
    save()

    await waitFor(() => {
      expect(screen.getByText('This phone number is already assigned to another party.')).toBeTruthy()
    })
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('an update collision shows the same inline error', async () => {
    apiFetchMock.mockRejectedValueOnce(DUP_ERROR())
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    // Mount closed first, then open with the party (the production lifecycle:
    // the in-render reset populates the fields only on a target CHANGE).
    const view = render(
      <MemoryRouter>
        <PartyFormModal isOpen={false} onClose={onClose} onSuccess={onSuccess} initialData={PARTY_ROW as any} />
      </MemoryRouter>,
    )
    view.rerender(
      <MemoryRouter>
        <PartyFormModal isOpen onClose={onClose} onSuccess={onSuccess} initialData={PARTY_ROW as any} />
      </MemoryRouter>,
    )

    // Change the number to another party's number, then save.
    fireEvent.change(screen.getByPlaceholderText('98765 43210'), { target: { value: '+91 98765 43211' } })
    save()

    await waitFor(() => {
      expect(screen.getByText('This phone number is already assigned to another party.')).toBeTruthy()
    })
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('editing the number clears the inline error (retry is possible)', async () => {
    apiFetchMock.mockRejectedValueOnce(DUP_ERROR())
    render(<MemoryRouter><PartyFormModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} /></MemoryRouter>)

    fillRequired()
    save()
    await waitFor(() => {
      expect(screen.getByText('This phone number is already assigned to another party.')).toBeTruthy()
    })

    fireEvent.change(screen.getByPlaceholderText('98765 43210'), { target: { value: '98765 43219' } })
    expect(screen.queryByText('This phone number is already assigned to another party.')).toBeNull()

    // A retry with a free number succeeds normally (the default
    // implementation resolves the create).
    save()
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Success', 'Party added successfully.'))
  })

  it('an unrelated server error still surfaces through the generic toast path', async () => {
    apiFetchMock.mockRejectedValueOnce(new ApiErrorMock('permission denied', '42501', 403, null))
    render(<MemoryRouter><PartyFormModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} /></MemoryRouter>)

    fillRequired()
    save()

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith('Error', 'permission denied')
    })
    expect(screen.queryByText('This phone number is already assigned to another party.')).toBeNull()
  })
})
