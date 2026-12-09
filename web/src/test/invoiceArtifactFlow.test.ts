// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The document-artifact flow integration — the network invariants of the
 * canonical document architecture (mandate §10):
 *
 *   viewer acquires (ONE backend PDF request on a true cache miss)
 *       → Save / Share / Print reuse the SAME artifact
 *       → ZERO additional backend PDF requests
 *
 * Only the network seam (`apiDownloadDocument`) and the print adapter's
 * rendering layer (`pdfjs-dist`) are mocked; the REAL acquisition ladder
 * (memory → in-flight dedupe → IndexedDB [mocked empty] → backend), the
 * REAL actions (downloadInvoicePdf / shareInvoicePdf / printInvoicePdf)
 * and the REAL hooks run. This proves the whole chain — the viewer and
 * every action share one artifact by exact backend version, no action
 * independently refetches a valid artifact, and PRINT renders the very
 * bytes the pipeline served (pdf.js receives the artifact, version for
 * version).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  pdfCacheGet: vi.fn(),
  pdfCacheLatestFor: vi.fn(),
  pdfCachePut: vi.fn(),
  pdfCacheDeleteObsolete: vi.fn(),
  pdfCacheSweep: vi.fn(),
  pdfCacheTouch: vi.fn(),
  pdfCacheClear: vi.fn(),
  apiDownloadDocument: vi.fn(),
  getDocument: vi.fn(),
}))

vi.mock('@/features/invoice/pdfDocumentCache', () => ({
  pdfCacheGet: mocks.pdfCacheGet,
  pdfCacheLatestFor: mocks.pdfCacheLatestFor,
  pdfCachePut: mocks.pdfCachePut,
  pdfCacheDeleteObsolete: mocks.pdfCacheDeleteObsolete,
  pdfCacheSweep: mocks.pdfCacheSweep,
  pdfCacheTouch: mocks.pdfCacheTouch,
  pdfCacheClear: mocks.pdfCacheClear,
}))
vi.mock('@/platform/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/api/client')>()),
  apiDownloadDocument: mocks.apiDownloadDocument,
}))
// pdf.js is the print adapter's rendering layer — mocked with a minimal
// one-page document so the REAL print flow runs end to end (artifact →
// pdf.js → print DOM → window.print) without a PDF engine.
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: mocks.getDocument,
}))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'pdf-worker.js' }))

import {
  buildInvoicePdf,
  clearInvoicePdfCache,
  downloadInvoicePdf,
  setInvoicePdfScope,
} from '@/features/invoice/download'
import { printInvoicePdf } from '@/features/invoice/print'
import { shareInvoicePdf } from '@/features/invoice/share'

// jsdom lacks URL.createObjectURL (the Save action's download anchor needs
// it) and a real print engine — both stubbed/mocked.
/** The Web Share API mock (jsdom ships none). */
const shareMock = vi.fn(async (_data?: ShareData) => undefined)
let printSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  URL.createObjectURL = vi.fn(() => 'blob:mock-url')
  URL.revokeObjectURL = vi.fn()
  const nav = navigator as unknown as Record<string, unknown>
  shareMock.mockClear()
  shareMock.mockResolvedValue(undefined)
  nav.share = shareMock
  nav.canShare = vi.fn(() => true)
  mocks.pdfCacheGet.mockResolvedValue(null)
  mocks.pdfCacheLatestFor.mockResolvedValue(null)
  mocks.pdfCachePut.mockResolvedValue(undefined)
  // The print adapter's pdf.js: a one-page A4 document whose render
  // resolves immediately — the print flow completes deterministically.
  mocks.getDocument.mockImplementation(() => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: () =>
        Promise.resolve({
          getViewport: ({ scale = 1 }: { scale?: number }) => ({
            width: 595.28 * scale,
            height: 841.89 * scale,
          }),
          render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
        }),
    }),
    destroy: () => Promise.resolve(),
  }))
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  clearInvoicePdfCache()
  setInvoicePdfScope('user-a')
})

function networkResponse(version: string) {
  return {
    blob: new Blob([`%PDF-1.4 ${version}`], { type: 'application/pdf' }),
    filename: `BILL-${version}.pdf`,
    version,
  }
}

/** Settles a jsdom print invocation: the REAL print adapter runs (pdf.js
 *  mocked one-page), window.print is a spy — the flow settles through the
 *  afterprint dismissal, returning the bytes pdf.js received. */
async function settleJsdomPrint(): Promise<string> {
  await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
  const { data } = mocks.getDocument.mock.calls[mocks.getDocument.mock.calls.length - 1][0] as {
    data: Uint8Array
  }
  window.dispatchEvent(new Event('afterprint'))
  return new TextDecoder().decode(data)
}

describe('the document-artifact flow — viewer and actions share ONE artifact', () => {
  it('viewer acquires once; Save / Share / Print cause ZERO additional PDF requests', async () => {
    mocks.apiDownloadDocument.mockResolvedValue(networkResponse('v1'))

    // The document viewer acquires the current artifact (ONE request).
    const viewed = await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    expect(viewed.version).toBe('v1')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)

    // Save — the SAME artifact, zero backend PDF requests.
    await downloadInvoicePdf('sale-1', 'sale', 'v1')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)

    // Share — the SAME artifact, zero backend PDF requests; the native
    // share sheet opened exactly once with the PDF file.
    await shareInvoicePdf('sale-1', 'sale', 'v1')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)
    expect(shareMock).toHaveBeenCalledTimes(1)
    const payload = shareMock.mock.calls[0][0] as ShareData
    const [file] = payload.files as File[]
    expect(file.name).toBe('BILL-v1.pdf')
    expect(file.type).toBe('application/pdf')

    // Print — the SAME artifact, zero backend PDF requests: pdf.js
    // received exactly the bytes the viewer's acquisition served.
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    const printedBytes = await settleJsdomPrint()
    await printed
    expect(printedBytes).toBe('%PDF-1.4 v1')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)

    // No new fetches of any kind: only the viewer's acquisition stored to
    // the persistent cache, and the print adapter created no object URLs
    // (its rendering path has no blob-URL lifecycle at all).
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1) // only the Save download anchor
    expect(mocks.pdfCachePut).toHaveBeenCalledTimes(1) // only the viewer's acquisition stored
  })

  it('a version change (stale artifact) re-acquires exactly once — the old artifact is never reused', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' }) // viewer: v1

    // The invoice changed: v2 is authoritative. The cached v1 artifact must
    // NOT be served — ONE fresh acquisition for v2.
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v2'))
    await downloadInvoicePdf('sale-1', 'sale', 'v2')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(2)

    // Every action now reuses v2 with zero further requests — and Print
    // renders v2's bytes (a stale v1 artifact can never print as current).
    await shareInvoicePdf('sale-1', 'sale', 'v2')
    const printed = printInvoicePdf('sale-1', 'sale', 'v2')
    const printedBytes = await settleJsdomPrint()
    await printed
    expect(printedBytes).toBe('%PDF-1.4 v2')
    await downloadInvoicePdf('sale-1', 'sale', 'v2')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(2)
  })

  it('version-less actions (list dropdown) revalidate via ETag — one conditional request, never unvalidated cache', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' }) // viewer: v1

    // A list-row save (no version): the cached artifact is a CANDIDATE —
    // revalidated through If-None-Match (a 304 proves it current).
    mocks.apiDownloadDocument.mockResolvedValueOnce('not-modified')
    await downloadInvoicePdf('sale-1', 'sale')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(2)
    expect(mocks.apiDownloadDocument).toHaveBeenLastCalledWith('/api/documents/sale/sale-1', {
      ifNoneMatch: '"v1"',
    })
  })
})
