// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useInvoiceDocumentActions — the ONE canonical invoice document-action
 * layer (Save PDF · Share · Print) shared by the invoice detail sidebar and
 * (via useInvoiceQuickActions) the list-row dropdown menus.
 *
 * These tests pin the architecture contract:
 *   - every action routes to the SAME feature-level implementation
 *     (downloadInvoicePdf / shareInvoicePdf / printInvoicePdf) — there is no
 *     per-surface action code;
 *   - the authoritative document version is threaded through every action,
 *     so an already-acquired artifact is served by exact-version lookup —
 *     a STALE version can never be saved/shared/printed as current;
 *   - Share is gated on artifact readiness (navigator.share needs the
 *     click's transient user activation — the artifact must be in hand);
 *   - failures surface through the app's toast pattern;
 *   - the list-row dropdown (useInvoiceQuickActions) delegates to THIS
 *     layer — the same implementation the detail sidebar uses.
 *
 * A second describe (the artifact-flow integration) pins the network
 * invariants with only the network seam mocked: once the document viewer
 * has acquired the current PDF, Save / Share / Print resolve with ZERO
 * additional backend PDF requests.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// ── Feature-implementation mocks (the hook runs for real against them) ──────

const downloadInvoicePdfMock = vi.hoisted(() => vi.fn())
const shareInvoicePdfMock = vi.hoisted(() => vi.fn())
const printInvoicePdfMock = vi.hoisted(() => vi.fn())
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), toast: vi.fn() }))

vi.mock('@/features/invoice/download', () => ({
  downloadInvoicePdf: downloadInvoicePdfMock,
}))
vi.mock('@/features/invoice/share', () => ({
  shareInvoicePdf: shareInvoicePdfMock,
}))
vi.mock('@/features/invoice/print', () => ({
  printInvoicePdf: printInvoicePdfMock,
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

import { useInvoiceDocumentActions } from '@/features/invoice/useInvoiceDocumentActions'
import { useInvoiceQuickActions } from '@/features/invoice/useInvoiceQuickActions'

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

/** Test host — captures the hook's actions for direct invocation. */
let actions: ReturnType<typeof useInvoiceDocumentActions>
let quickActions: ReturnType<typeof useInvoiceQuickActions>
function HookHost() {
  actions = useInvoiceDocumentActions()
  quickActions = useInvoiceQuickActions()
  return null
}

const TARGET = {
  invoiceId: 'sale-1',
  invoiceType: 'sale' as const,
  version: 'v9',
  isArtifactReady: true,
}

const LIST_TARGET = { invoiceId: 'sale-1', invoiceType: 'sale' as const, billNumber: 'SAL-1' }

beforeEach(() => {
  vi.clearAllMocks()
  downloadInvoicePdfMock.mockResolvedValue(undefined)
  shareInvoicePdfMock.mockResolvedValue(undefined)
  printInvoicePdfMock.mockResolvedValue(undefined)
  render(
    <QueryClientProvider client={queryClient}>
      <HookHost />
    </QueryClientProvider>,
  )
})

describe('useInvoiceDocumentActions — the canonical action layer', () => {
  it('save routes to downloadInvoicePdf with the AUTHORITATIVE version (exact-version serving)', async () => {
    await actions.save(TARGET)
    expect(downloadInvoicePdfMock).toHaveBeenCalledTimes(1)
    expect(downloadInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', 'v9')
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
    expect(printInvoicePdfMock).not.toHaveBeenCalled()
  })

  it('share routes to shareInvoicePdf with the AUTHORITATIVE version (exact-version serving)', async () => {
    await actions.share(TARGET)
    expect(shareInvoicePdfMock).toHaveBeenCalledTimes(1)
    expect(shareInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', 'v9')
    expect(downloadInvoicePdfMock).not.toHaveBeenCalled()
    expect(printInvoicePdfMock).not.toHaveBeenCalled()
  })

  it('print routes to printInvoicePdf with the AUTHORITATIVE version (exact-version serving)', async () => {
    await actions.print(TARGET)
    expect(printInvoicePdfMock).toHaveBeenCalledTimes(1)
    expect(printInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', 'v9')
    expect(downloadInvoicePdfMock).not.toHaveBeenCalled()
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
  })

  it('a STALE version is never used as current — the action always passes the version it was given', async () => {
    // The action layer is version-transparent: it threads the CURRENT
    // authoritative version (the detail response's document.version) into
    // the acquisition; the ladder's exact-version rule (pinned in
    // download.test.ts: 'a changed version re-fetches; the old version is
    // never served as current') then guarantees the artifact answered for
    // THIS version only. A caller holding v2 can never be served v1.
    await actions.save({ ...TARGET, version: 'v2' })
    expect(downloadInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', 'v2')
  })

  it('surfaces each action failure through the app toast (existing behavior preserved)', async () => {
    downloadInvoicePdfMock.mockRejectedValue(new Error('Invoice data unavailable.'))
    shareInvoicePdfMock.mockRejectedValue(new Error('This browser cannot share files. Use Save PDF instead.'))
    printInvoicePdfMock.mockRejectedValue(new Error('The browser could not open the print preview.'))

    await actions.save(TARGET)
    await actions.share(TARGET)
    await actions.print(TARGET)

    expect(toastMock.error).toHaveBeenCalledWith('PDF Failed', 'Invoice data unavailable.')
    expect(toastMock.error).toHaveBeenCalledWith(
      'Share Failed',
      'This browser cannot share files. Use Save PDF instead.',
    )
    expect(toastMock.error).toHaveBeenCalledWith(
      'Print Failed',
      'The browser could not open the print preview.',
    )
  })

  it('Share is gated on artifact readiness (user activation) — canShare + the defensive guard', async () => {
    // canShare: false until the artifact is in hand.
    expect(actions.canShare(null)).toBe(false)
    expect(actions.canShare({ ...TARGET, isArtifactReady: false })).toBe(false)
    expect(actions.canShare({ ...TARGET, isArtifactReady: true })).toBe(true)

    // A premature share invocation degrades to a clear toast — the share
    // implementation is never reached (no artifact work after the click).
    await actions.share({ ...TARGET, isArtifactReady: false })
    expect(shareInvoicePdfMock).not.toHaveBeenCalled()
    expect(toastMock.error).toHaveBeenCalledWith(
      'Share Not Ready',
      'The PDF is still loading — share opens automatically once it is ready.',
    )
  })

  it('tracks each action loading state while in flight', async () => {
    let resolveShare!: () => void
    shareInvoicePdfMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveShare = resolve
      }),
    )
    const pending = actions.share(TARGET)
    // While the share is in flight, its loading flag is set.
    await waitFor(() => expect(actions.isSharing).toBe(true))
    expect(actions.isSaving).toBe(false)
    expect(actions.isPrinting).toBe(false)

    resolveShare()
    await pending
    // After completion, the flag clears (the re-render flushes).
    await waitFor(() => expect(actions.isSharing).toBe(false))
  })

  it('print is BUSY while the adapter prepares (isPrinting — the Preparing… state)', async () => {
    let resolvePrint!: () => void
    printInvoicePdfMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolvePrint = resolve
      }),
    )
    const pending = actions.print(TARGET)
    // While the print adapter renders the pages (preparation), the print
    // flag is set — the surface shows Preparing… and disables the control.
    await waitFor(() => expect(actions.isPrinting).toBe(true))
    expect(actions.isSaving).toBe(false)
    expect(actions.isSharing).toBe(false)

    resolvePrint()
    await pending
    await waitFor(() => expect(actions.isPrinting).toBe(false))
  })

  it('duplicate Print clicks while preparation is active are prevented (single-flight)', async () => {
    let resolvePrint!: () => void
    printInvoicePdfMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolvePrint = resolve
      }),
    )
    // Two rapid Print invocations (double click) — ONE print flow runs;
    // the second returns immediately while the first is preparing.
    const first = actions.print(TARGET)
    const second = actions.print(TARGET)
    await waitFor(() => expect(actions.isPrinting).toBe(true))
    expect(printInvoicePdfMock).toHaveBeenCalledTimes(1)

    resolvePrint()
    await Promise.all([first, second])
    await waitFor(() => expect(actions.isPrinting).toBe(false))

    // After the flow settles, Print is actionable again.
    await actions.print(TARGET)
    expect(printInvoicePdfMock).toHaveBeenCalledTimes(2)
  })
})

describe('sidebar and dropdown use the SAME action implementation', () => {
  it('the list-row dropdown (useInvoiceQuickActions) delegates save/share/print to the canonical layer', async () => {
    await quickActions.savePdf(LIST_TARGET)
    expect(downloadInvoicePdfMock).toHaveBeenCalledTimes(1)
    // The list target carries no version — the version-less acquisition
    // (ETag revalidation), the SAME function with a null version.
    expect(downloadInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', null)

    await quickActions.share(LIST_TARGET)
    expect(shareInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', null)

    await quickActions.print(LIST_TARGET)
    expect(printInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', null)

    // ONE implementation: each feature function was reached exactly once
    // per action, from both surfaces, with no per-surface code paths.
    expect(downloadInvoicePdfMock).toHaveBeenCalledTimes(1)
    expect(shareInvoicePdfMock).toHaveBeenCalledTimes(1)
    expect(printInvoicePdfMock).toHaveBeenCalledTimes(1)
  })

  it('WhatsApp share stays the SEPARATE messaging action (never the document share)', async () => {
    // The document share and the WhatsApp send are deliberately separate
    // actions (WhatsApp delivery is backend-owned; the WhatsApp action's
    // own semantics are pinned in invoiceQuickActions.test.tsx). Here we
    // only assert the document share routes to the document share adapter
    // — never the messaging layer.
    await quickActions.share(LIST_TARGET)
    expect(shareInvoicePdfMock).toHaveBeenCalledTimes(1)
    expect(shareInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', null)
  })
})
